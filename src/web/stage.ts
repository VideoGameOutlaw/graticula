/** Shared canvas plumbing: high-density sizing, pointer, wheel, pinch and keyboard input, and the chart frame. */

export interface StageEvents {
  draw(ctx: CanvasRenderingContext2D, width: number, height: number, dpr: number): boolean | void;
  drag?(dx: number, dy: number, x: number, y: number): void;
  /** Return true to take the drag over from panning. */
  press?(x: number, y: number): boolean;
  move?(x: number, y: number): void;
  release?(x: number, y: number): void;
  tap?(x: number, y: number): void;
  zoom?(factor: number, x: number, y: number): void;
  turn?(radians: number, x: number, y: number): void;
  hover?(x: number, y: number): void;
  key?(k: string, shift: boolean): boolean;
}

export class Stage {
  readonly ctx: CanvasRenderingContext2D;
  width = 0;
  height = 0;
  private dpr = 1;
  private pending = false;
  private readonly pointers = new Map<number, { x: number; y: number }>();

  constructor(readonly canvas: HTMLCanvasElement, private readonly ev: StageEvents) {
    this.ctx = canvas.getContext('2d')!;
    canvas.tabIndex = 0;
    new ResizeObserver(() => this.resize()).observe(canvas);
    this.listen();
    this.resize();
  }

  private resize(): void {
    const r = this.canvas.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return;
    this.dpr = Math.min(2, window.devicePixelRatio || 1);
    this.width = r.width; this.height = r.height;
    this.canvas.width = Math.round(r.width * this.dpr); this.canvas.height = Math.round(r.height * this.dpr);
    this.redraw();
  }

  redraw(): void {
    if (this.pending) return;
    this.pending = true;
    requestAnimationFrame(() => {
      this.pending = false;
      if (this.width < 2 || this.canvas.offsetParent === null) return;
      this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      this.ctx.clearRect(0, 0, this.width, this.height);
      if (this.ev.draw(this.ctx, this.width, this.height, this.dpr)) this.redraw();
    });
  }

  private at(e: PointerEvent | WheelEvent): { x: number; y: number } {
    const r = this.canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  private listen(): void {
    const { canvas: c, ev } = this;
    let held = false, moved = 0, start = { x: 0, y: 0 };
    c.addEventListener('pointerdown', e => {
      const p = this.at(e);
      c.setPointerCapture(e.pointerId);
      this.pointers.set(e.pointerId, p);
      if (this.pointers.size === 1) { moved = 0; start = p; held = ev.press?.(p.x, p.y) ?? false; }
    });
    c.addEventListener('pointermove', e => {
      const p = this.at(e), old = this.pointers.get(e.pointerId);
      if (!old) { ev.hover?.(p.x, p.y); return; }
      if (this.pointers.size === 1) {
        moved = Math.max(moved, Math.hypot(p.x - start.x, p.y - start.y));
        if (held) ev.move?.(p.x, p.y); else if (moved > 3) ev.drag?.(p.x - old.x, p.y - old.y, p.x, p.y);
      } else {
        const other = [...this.pointers].find(([i]) => i !== e.pointerId)![1];
        const d0 = Math.hypot(old.x - other.x, old.y - other.y), d1 = Math.hypot(p.x - other.x, p.y - other.y);
        const mx = (p.x + other.x) / 2, my = (p.y + other.y) / 2;
        if (d0 > 8) ev.zoom?.(d1 / d0, mx, my);
        ev.turn?.(Math.atan2(p.y - other.y, p.x - other.x) - Math.atan2(old.y - other.y, old.x - other.x), mx, my);
        ev.drag?.((p.x - old.x) / 2, (p.y - old.y) / 2, mx, my);
        moved = 99;
      }
      this.pointers.set(e.pointerId, p);
      this.redraw();
    });
    const up = (e: PointerEvent): void => {
      if (!this.pointers.delete(e.pointerId)) return;
      const p = this.at(e);
      if (held && !this.pointers.size) ev.release?.(p.x, p.y);
      else if (moved <= 3 && e.type === 'pointerup') ev.tap?.(p.x, p.y);
      held = false;
      this.redraw();
    };
    c.addEventListener('pointerup', up);
    c.addEventListener('pointercancel', up);
    c.addEventListener('wheel', e => {
      if (!ev.zoom) return;
      e.preventDefault();
      const p = this.at(e);
      if (e.altKey && ev.turn) ev.turn(e.deltaY * 0.002, p.x, p.y);
      else ev.zoom(Math.exp(-e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.0022)), p.x, p.y);
      this.redraw();
    }, { passive: false });
    c.addEventListener('keydown', e => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      let used = ev.key?.(e.key, e.shiftKey) ?? false;
      if (!used) {
        const step = e.shiftKey ? 90 : 30, w = this.width / 2, h = this.height / 2;
        used = true;
        if (e.key === 'ArrowLeft') ev.drag?.(step, 0, w, h);
        else if (e.key === 'ArrowRight') ev.drag?.(-step, 0, w, h);
        else if (e.key === 'ArrowUp') ev.drag?.(0, step, w, h);
        else if (e.key === 'ArrowDown') ev.drag?.(0, -step, w, h);
        else if ((e.key === '+' || e.key === '=') && ev.zoom) ev.zoom(1.35, w, h);
        else if (e.key === '-' && ev.zoom) ev.zoom(1 / 1.35, w, h);
        else used = false;
      }
      if (used) { e.preventDefault(); this.redraw(); }
    });
  }
}

/** Black-and-white minute border, as on a printed chart. `period` is the length of one alternation in pixels. */
export function chartFrame(ctx: CanvasRenderingContext2D, w: number, h: number, period = 26, t = 7): void {
  ctx.save();
  ctx.fillStyle = '#fffaf0';
  ctx.fillRect(0, 0, w, t); ctx.fillRect(0, h - t, w, t); ctx.fillRect(0, 0, t, h); ctx.fillRect(w - t, 0, t, h);
  ctx.fillStyle = '#17313b';
  const nx = Math.max(2, Math.round((w - 2 * t) / period / 2) * 2 + 1), ny = Math.max(2, Math.round((h - 2 * t) / period / 2) * 2 + 1);
  const dx = (w - 2 * t) / nx, dy = (h - 2 * t) / ny;
  for (let i = 0; i < nx; i += 2) { ctx.fillRect(t + i * dx, 2, dx, t - 4); ctx.fillRect(t + i * dx, h - t + 2, dx, t - 4); }
  for (let i = 0; i < ny; i += 2) { ctx.fillRect(2, t + i * dy, t - 4, dy); ctx.fillRect(w - t + 2, t + i * dy, t - 4, dy); }
  ctx.strokeStyle = '#17313b';
  ctx.lineWidth = 1;
  ctx.strokeRect(0.5, 0.5, w - 1, h - 1);
  ctx.strokeRect(t - 0.5, t - 0.5, w - 2 * t + 1, h - 2 * t + 1);
  ctx.restore();
}

type Child = Node | string;
/** Small element builder. */
export function el<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, ...kids: Child[]): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  e.append(...kids);
  return e;
}

export function button(label: string, f: () => void, title?: string): HTMLButtonElement {
  const b = el('button', { type: 'button', ...(title ? { 'aria-label': title, title } : {}) }, label);
  b.addEventListener('click', f);
  return b;
}

/** Radio group drawn as a row of buttons. */
export function choice<T extends string>(legend: string, options: readonly (readonly [T, string])[], value: T, f: (v: T) => void): HTMLFieldSetElement {
  const set = el('fieldset', { class: 'choice' }, el('legend', {}, legend));
  const name = `c${Math.random().toString(36).slice(2)}`;
  for (const [v, text] of options) {
    const i = el('input', { type: 'radio', name, value: v });
    i.checked = v === value;
    i.addEventListener('change', () => f(v));
    set.append(el('label', {}, i, el('span', {}, text)));
  }
  return set;
}

export function slider(label: string, min: number, max: number, step: number, value: number, show: (v: number) => string, f: (v: number) => void): HTMLLabelElement {
  const i = el('input', { type: 'range', min: String(min), max: String(max), step: String(step) }), out = el('output');
  i.value = String(value);
  out.textContent = show(value);
  i.addEventListener('input', () => { out.textContent = show(Number(i.value)); f(Number(i.value)); });
  return el('label', { class: 'slider' }, el('span', {}, label, ' ', out), i);
}

export function check(label: string, on: boolean, f: (v: boolean) => void): HTMLLabelElement {
  const i = el('input', { type: 'checkbox' });
  i.checked = on;
  i.addEventListener('change', () => f(i.checked));
  return el('label', { class: 'check' }, i, el('span', {}, label));
}

/** Two-column list of readings. */
export function readings(): { node: HTMLDListElement; set(rows: readonly (readonly [string, string])[]): void } {
  const node = el('dl', { class: 'readings', 'aria-live': 'polite' });
  return { node, set(rows) { node.replaceChildren(...rows.flatMap(([k, v]) => [el('dt', {}, k), el('dd', {}, v)])); } };
}

export const fmt = (v: number, d = 0): string => v.toLocaleString('en-GB', { minimumFractionDigits: d, maximumFractionDigits: d });

export function dms(v: number, pos: string, neg: string): string {
  const s = Math.round(Math.abs(v) * 3600), d = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
  return `${d}°${String(m).padStart(2, '0')}′${String(s % 60).padStart(2, '0')}″${v < 0 ? neg : pos}`;
}

export interface View { panel: HTMLElement; side: HTMLElement; show(): void }
/** Canvas with its accessible name, ready for a Stage. */
export function canvasFor(label: string): HTMLCanvasElement {
  return el('canvas', { role: 'application', 'aria-roledescription': 'interactive map', 'aria-label': label });
}
