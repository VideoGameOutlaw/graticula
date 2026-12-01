import { SoftCanvas, SoftPath2D } from './softcanvas.js';
import type { Font } from './ttf.js';

type Listener = (e: Record<string, unknown>) => void;

/** A DOM stand-in with elements, attributes, events and canvases; no layout. */
export class FakeElement {
  children: (FakeElement | string)[] = [];
  readonly attrs = new Map<string, string>();
  readonly dataset: Record<string, string> = {};
  readonly style: Record<string, string> = {};
  private readonly listeners = new Map<string, Listener[]>();
  value = ''; checked = false; hidden = false; tabIndex = -1; offsetParent: unknown = {};
  box = { width: 900, height: 600, left: 0, top: 0 };
  private soft: SoftCanvas | null = null;
  constructor(readonly tag: string, private readonly font: Font | null) {}

  setAttribute(k: string, v: string): void { this.attrs.set(k, v); if (k === 'value') this.value = v; if (this.tag === 'canvas' && (k === 'width' || k === 'height')) this.canvas()[k] = Number(v); }
  append(...k: (FakeElement | string)[]): void { this.children.push(...k); }
  replaceChildren(...k: (FakeElement | string)[]): void { this.children = k; }
  addEventListener(t: string, f: Listener): void { const l = this.listeners.get(t); if (l) l.push(f); else this.listeners.set(t, [f]); }
  fire(t: string, e: Record<string, unknown> = {}): void { for (const f of this.listeners.get(t) ?? []) f({ preventDefault: () => undefined, type: t, pointerId: 1, deltaMode: 0, ...e }); }
  focus(): void { this.fire('focus'); }
  setPointerCapture(): void { /* Nothing to capture without a pointer. */ }
  getBoundingClientRect(): { width: number; height: number; left: number; top: number } { return this.box; }
  canvas(): SoftCanvas { return (this.soft ??= new SoftCanvas(this.font)); }
  getContext(): unknown { return this.canvas().getContext(); }
  get width(): number { return this.canvas().width; }
  set width(v: number) { this.canvas().width = v; }
  get height(): number { return this.canvas().height; }
  set height(v: number) { this.canvas().height = v; }
  get textContent(): string { return this.children.map(c => (typeof c === 'string' ? c : c.textContent)).join(''); }
  set textContent(v: string) { this.children = [v]; }
  find(pred: (e: FakeElement) => boolean): FakeElement | null {
    for (const c of this.children) if (typeof c !== 'string') { if (pred(c)) return c; const r = c.find(pred); if (r) return r; }
    return null;
  }
  all(tag: string): FakeElement[] { return this.children.flatMap(c => (typeof c === 'string' ? [] : [...(c.tag === tag ? [c] : []), ...c.all(tag)])); }
}

/** Install the globals the workbench needs. Frames are run by calling `frames`. */
export function installDom(font: Font | null, fetcher: (url: string) => Uint8Array): { frames: (max?: number) => void } {
  let queue: (() => void)[] = [];
  const g = globalThis as unknown as Record<string, unknown>;
  g['document'] = { createElement: (t: string) => new FakeElement(t, font) };
  g['window'] = { devicePixelRatio: 1 };
  g['ResizeObserver'] = class { observe(): void { /* Size is fixed here. */ } };
  g['requestAnimationFrame'] = (f: () => void): void => { queue.push(f); };
  g['matchMedia'] = () => ({ matches: true });
  g['Path2D'] = SoftPath2D;
  g['fetch'] = async (u: string) => { const b = fetcher(u); return { ok: true, arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength), json: async () => JSON.parse(new TextDecoder().decode(b)) as unknown }; };
  return { frames(max = 40) { for (let i = 0; i < max && queue.length; i++) { const q = queue; queue = []; q.forEach(f => f()); } } };
}
