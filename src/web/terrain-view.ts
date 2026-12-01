import type { Contour } from '../terrain/contours.js';
import { hillshade, slopeAspect, type Dem } from '../terrain/grid.js';
import { flowPath, watershed, type Drainage } from '../terrain/hydrology.js';
import { lineOfSight, viewshedRows } from '../terrain/visibility.js';
import { inBackground } from './background.js';
import { button, canvasFor, chartFrame, check, choice, el, fmt, readings, slider, Stage, type View } from './stage.js';

const N = 220;
const TINT: readonly (readonly [number, number, number])[] = [[190, 205, 160], [214, 218, 168], [239, 226, 178], [226, 200, 150], [204, 168, 124], [178, 140, 112], [226, 220, 214]];

export function terrainView(): View {
  const canvas = canvasFor('Relief map. Click to pick a point; arrow keys move it.');
  const info = readings(), wait = el('p', { class: 'note', role: 'status' }, 'Eroding the landscape');
  let dem: Dem | null = null, flow!: Drainage, lines: Contour[] = [], rivers: { points: [number, number][]; acc: number }[] = [];
  let seed = 21, sun = 315, tool: 'basin' | 'view' | 'sight' = 'basin', pick: [number, number] = [150, 120], from: [number, number] = [60, 60], showContours = true, showStreams = true;
  let building = false, relief: HTMLCanvasElement | null = null, mask: HTMLCanvasElement | null = null, path: [number, number][] = [];
  const image = (f: (i: number) => readonly [number, number, number, number]): HTMLCanvasElement => {
    const c = document.createElement('canvas');
    c.width = c.height = N;
    const x = c.getContext('2d')!, im = x.createImageData(N, N);
    for (let i = 0; i < N * N; i++) im.data.set(f(i), 4 * i);
    x.putImageData(im, 0, 0);
    return c;
  };
  const shade = (): void => {
    if (!dem) return;
    const d = dem, hs = hillshade(d, sun, 42, 1.3);
    let lo = Infinity, hi = -Infinity;
    for (const v of d.z) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
    relief = image(i => {
      const t = ((d.z[i]! - lo) / (hi - lo)) * (TINT.length - 1.001), k = Math.floor(t), u = t - k, s = 0.5 + 0.72 * hs[i]!;
      const c = TINT[k]!.map((v, j) => Math.min(255, (v + (TINT[k + 1]![j]! - v) * u) * s));
      return [c[0]!, c[1]!, c[2]!, 255];
    });
  };
  let surveyNo = 0;
  /** Viewshed in slices, so that the page stays responsive. */
  const survey = (d: Dem, x: number, y: number, rows: [string, string][]): void => {
    const mine = surveyNo, work = viewshedRows(d, x, y, { observer: 10 });
    let spent = 0, said = '';
    const part = (): void => {
      if (mine !== surveyNo) return;
      const t = performance.now();
      let s = work.next();
      while (!s.done && performance.now() - t < 30) s = work.next();
      spent += performance.now() - t;
      if (!s.done) {
        const note = `surveyed ${fmt(10 * Math.floor(10 * s.value))} %`;
        if (note !== said) info.set([...rows, ['Visible', said = note]]);
        setTimeout(part, 0);
        return;
      }
      const m = s.value, n = m.reduce((a, v) => a + v, 0);
      mask = image(k => (m[k] ? [163, 25, 91, 105] : [0, 0, 0, 0]));
      info.set([...rows, ['Visible', `${fmt((100 * n) / m.length, 1)} %`], ['Sight lines', fmt(m.length)], ['Time', `${fmt(spent)} ms`]]);
      stage.redraw();
    };
    part();
  };
  const query = (): void => {
    surveyNo++;
    if (!dem) return;
    const d = dem, [x, y] = pick, i = y * N + x, sl = slopeAspect(d, x, y);
    const rows: [string, string][] = [['Height', `${fmt(d.z[i]!, 1)} m`], ['Slope', `${fmt(sl.slope, 1)}°`], ['Faces', Number.isNaN(sl.aspect) ? 'flat' : `${fmt(sl.aspect)}°`]];
    path = [];
    mask = null;
    if (tool === 'basin') {
      const m = watershed(d, flow, x, y), cells = m.reduce((a, v) => a + v, 0);
      path = flowPath(d, flow, x, y);
      mask = image(k => (m[k] ? [31, 90, 120, 120] : [0, 0, 0, 0]));
      rows.push(['Catchment', `${fmt((cells * d.cell * d.cell) / 1e6, 3)} km²`], ['Path to the edge', `${fmt((path.length * d.cell) / 1000, 2)} km`], ['Filled pit depth', `${fmt(flow.filled[i]! - d.z[i]!, 2)} m`]);
    } else if (tool === 'view') {
      survey(d, x, y, rows);
      return;
    } else {
      const r = lineOfSight(d, from[0], from[1], x, y, { observer: 2, target: 2 });
      rows.push(['Distance', `${fmt((Math.hypot(x - from[0], y - from[1]) * d.cell) / 1000, 2)} km`], ['Sight', r.visible ? 'clear' : 'blocked'], ['Curvature drop', `${fmt(((Math.hypot(x - from[0], y - from[1]) * d.cell) ** 2 * 0.87) / (2 * 6371008.77), 2)} m`]);
    }
    info.set(rows);
  };
  const build = (): void => {
    const t = performance.now(), mine = seed;
    building = true;
    wait.hidden = false;
    void inBackground('terrain', { seed, size: N, cell: 40, drops: 26000 }).then(r => {
      if (mine !== seed) return;
      building = false;
      ({ dem, flow, lines, rivers } = r);
      pick = [...rivers.reduce<(typeof rivers)[number] | null>((m, s) => (m && m.acc >= s.acc ? m : s), null)?.points.at(-6) ?? pick];
      wait.textContent = `Built in ${fmt(performance.now() - t)} ms`;
      shade(); query(); stage.redraw();
    }, (e: Error) => { if (mine === seed) { building = false; wait.textContent = `The landscape could not be built: ${e.message}`; } });
  };
  const box = (w: number, h: number): { k: number; x: number; y: number } => { const k = (Math.min(w, h) - 16) / (N - 1); return { k, x: (w - k * (N - 1)) / 2, y: (h - k * (N - 1)) / 2 }; };
  const stage = new Stage(canvas, {
    draw(ctx, w, h) {
      ctx.fillStyle = '#e7efe9'; ctx.fillRect(0, 0, w, h);
      if (!dem || !relief) { chartFrame(ctx, w, h); return; }
      const v = box(w, h), X = (x: number): number => v.x + x * v.k, Y = (y: number): number => v.y + y * v.k, D = dem;
      ctx.imageSmoothingEnabled = true;
      // Pixels are samples, so each covers half a cell either side.
      ctx.drawImage(relief, X(-0.5), Y(-0.5), N * v.k, N * v.k);
      if (mask) ctx.drawImage(mask, X(-0.5), Y(-0.5), N * v.k, N * v.k);
      ctx.lineJoin = 'round'; ctx.lineCap = 'round';
      if (showContours) for (const bold of [false, true]) {
        ctx.beginPath();
        for (const c of lines) {
          if ((Math.round(c.level) % 200 === 0) !== bold) continue;
          c.points.forEach((p, i) => (i ? ctx.lineTo(X(p[0]), Y(p[1])) : ctx.moveTo(X(p[0]), Y(p[1]))));
          if (c.closed) ctx.closePath();
        }
        ctx.strokeStyle = bold ? 'rgba(104,62,28,0.85)' : 'rgba(104,62,28,0.42)'; ctx.lineWidth = bold ? 1.2 : 0.7; ctx.stroke();
      }
      if (showStreams) for (const s of rivers) {
        ctx.beginPath(); s.points.forEach((p, i) => (i ? ctx.lineTo(X(p[0]), Y(p[1])) : ctx.moveTo(X(p[0]), Y(p[1]))));
        ctx.strokeStyle = '#1f5a78'; ctx.lineWidth = Math.min(4.5, 0.5 + Math.sqrt(s.acc) / 32); ctx.stroke();
      }
      if (path.length) { ctx.beginPath(); path.forEach((p, i) => (i ? ctx.lineTo(X(p[0]), Y(p[1])) : ctx.moveTo(X(p[0]), Y(p[1])))); ctx.strokeStyle = '#a3195b'; ctx.lineWidth = 2.4; ctx.stroke(); }
      if (tool === 'sight') {
        const r = lineOfSight(D, from[0], from[1], pick[0], pick[1], { observer: 2, target: 2 });
        ctx.beginPath(); ctx.moveTo(X(from[0]), Y(from[1])); ctx.lineTo(X(pick[0]), Y(pick[1])); ctx.strokeStyle = r.visible ? '#2f6b3a' : '#a3195b'; ctx.lineWidth = 2.6; ctx.setLineDash(r.visible ? [] : [7, 5]); ctx.stroke(); ctx.setLineDash([]);
        if (r.blockedAt) { ctx.beginPath(); ctx.arc(X(r.blockedAt[0]), Y(r.blockedAt[1]), 5, 0, 7); ctx.fillStyle = '#a3195b'; ctx.fill(); }
        profile(ctx, D, from, pick, w, h);
        dot(ctx, X(from[0]), Y(from[1]), '#17313b');
      }
      dot(ctx, X(pick[0]), Y(pick[1]), '#a3195b');
      chartFrame(ctx, w, h);
    },
    tap(x, y) {
      const v = box(stage.width, stage.height), i = Math.round((x - v.x) / v.k), j = Math.round((y - v.y) / v.k);
      if (i < 0 || j < 0 || i >= N || j >= N) return;
      if (tool === 'sight') from = pick;
      pick = [i, j];
      query();
    },
    key(k, shift) {
      const d: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }, m = d[k];
      if (!m) return false;
      const s = shift ? 10 : 1;
      pick = [Math.max(0, Math.min(N - 1, pick[0] + m[0] * s)), Math.max(0, Math.min(N - 1, pick[1] + m[1] * s))];
      query();
      return true;
    },
  });
  const side = el('div', {}, el('h2', {}, 'Terrain'), el('p', {}, 'Ridged noise worn down by 26,000 raindrops. Click anywhere to trace what drains there, what can be seen, or a line of sight with the Earth’s curvature.'),
    choice('Click shows', [['basin', 'Watershed'], ['view', 'Viewshed'], ['sight', 'Line of sight']] as const, 'basin', v => { tool = v; query(); stage.redraw(); }),
    slider('Sun from', 0, 345, 15, sun, v => `${v}°`, v => { sun = v; shade(); stage.redraw(); }),
    el('div', { class: 'row' }, check('Contours, 40 m', true, v => { showContours = v; stage.redraw(); }), check('Streams', true, v => { showStreams = v; stage.redraw(); }), button('New landscape', () => { seed += 1; wait.textContent = 'Eroding the landscape'; build(); })), wait, info.node);
  return { panel: canvas, side, show() { if (!dem && !building) build(); stage.redraw(); } };
}

function dot(ctx: CanvasRenderingContext2D, x: number, y: number, c: string): void {
  ctx.beginPath(); ctx.arc(x, y, 6, 0, 7); ctx.fillStyle = '#fffaf0'; ctx.fill(); ctx.strokeStyle = c; ctx.lineWidth = 2.4; ctx.stroke();
}

/** Height profile along the sight line, drawn in the corner. */
function profile(ctx: CanvasRenderingContext2D, d: Dem, a: [number, number], b: [number, number], w: number, h: number): void {
  const n = 120, pw = Math.min(300, w - 40), ph = 74, x0 = 18, y0 = h - ph - 18, z: number[] = [];
  const at = (x: number, y: number): number => d.z[Math.round(y) * d.w + Math.round(x)]!;
  const L = Math.hypot(b[0] - a[0], b[1] - a[1]) * d.cell;
  for (let i = 0; i <= n; i++) { const t = i / n, s = t * L; z.push(at(a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])) - (s * s * 0.87) / (2 * 6371008.77)); }
  const lo = Math.min(...z), hi = Math.max(...z, z[0]! + 4) + 1, Y = (v: number): number => y0 + ph - 8 - ((v - lo) / (hi - lo)) * (ph - 18), X = (i: number): number => x0 + 6 + (i / n) * (pw - 12);
  ctx.fillStyle = 'rgba(255,250,240,0.92)'; ctx.fillRect(x0, y0, pw, ph); ctx.strokeStyle = '#17313b'; ctx.lineWidth = 1; ctx.strokeRect(x0 + 0.5, y0 + 0.5, pw - 1, ph - 1);
  ctx.beginPath(); ctx.moveTo(X(0), y0 + ph - 4); z.forEach((v, i) => ctx.lineTo(X(i), Y(v))); ctx.lineTo(X(n), y0 + ph - 4); ctx.closePath(); ctx.fillStyle = '#dfc88e'; ctx.fill(); ctx.strokeStyle = '#683e1c'; ctx.stroke();
  ctx.beginPath(); ctx.moveTo(X(0), Y(z[0]! + 2)); ctx.lineTo(X(n), Y(z[n]! + 2)); ctx.strokeStyle = '#a3195b'; ctx.lineWidth = 1.4; ctx.stroke();
}
