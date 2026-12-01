import { Rng } from '../core/rng.js';
import { buffer, labelPoint } from '../geom/algorithms.js';
import { triangulatePolygon } from '../geom/cdt.js';
import { overlay, type Op } from '../geom/overlay.js';
import { area, type MultiPolygon, type Pt } from '../geom/types.js';
import { medialAxis } from '../geom/voronoi.js';
import { button, canvasFor, chartFrame, check, choice, el, fmt, readings, slider, Stage, type View } from './stage.js';

type Mode = Op;
const W = 600, H = 420;

function blob(r: Rng, cx: number, cy: number, n: number, lo: number, hi: number): Pt[] {
  return Array.from({ length: n }, (_, i) => { const a = (i * 2 * Math.PI) / n, d = r.range(lo, hi); return [cx + d * Math.cos(a), cy + d * Math.sin(a)] as Pt; });
}

export function overlayView(): View {
  const canvas = canvasFor('Two shapes. Drag a corner to move it, or drag inside shape B to move the whole shape. Arrow keys move shape B.');
  const info = readings();
  let seed = 4, A: Pt[] = [], B: Pt[] = [], mode: Mode = 'intersection', dist = 0, mesh = false, axis = false, mark = true;
  let held: { s: 0 | 1; i: number } | null = null, last: Pt = [0, 0], ms = 0, result: MultiPolygon = [];
  const reset = (): void => {
    const r = new Rng(seed);
    A = blob(r, 240, 210, r.int(7, 12), 70, 190); B = blob(r, 370, 210, r.int(6, 11), 60, 180);
  };
  const view = (w: number, h: number): { k: number; x: number; y: number } => { const k = Math.min(w / W, h / H) * 0.94; return { k, x: (w - W * k) / 2, y: (h - H * k) / 2 }; };
  const compute = (): void => {
    const t = performance.now();
    // Self-crossing input is fine: the even-odd rule decides what is inside.
    result = overlay([[A]], [[B]], mode);
    if (dist !== 0) result = buffer(result, dist, 24);
    ms = performance.now() - t;
    const u = area(overlay([[A]], [[B]], 'union')), i = area(overlay([[A]], [[B]], 'intersection')), a = area(overlay([[A]], [], 'union')), b = area(overlay([[B]], [], 'union'));
    info.set([['Area of A', fmt(a, 1)], ['Area of B', fmt(b, 1)], ['Union', fmt(u, 1)], ['Intersection', fmt(i, 1)], ['A + B − union − intersection', (a + b - u - i).toExponential(1)],
      ['Result area', fmt(area(result), 1)], ['Polygons', String(result.length)], ['Holes', String(result.reduce((s, p) => s + p.length - 1, 0))],
      ['Corners', String(result.flat(2).length)], ['Time', `${fmt(ms, 2)} ms`]]);
  };
  const path = (ctx: CanvasRenderingContext2D, r: readonly Pt[], v: { k: number; x: number; y: number }): void => {
    r.forEach((p, i) => { if (i) ctx.lineTo(v.x + p[0] * v.k, v.y + p[1] * v.k); else ctx.moveTo(v.x + p[0] * v.k, v.y + p[1] * v.k); });
    ctx.closePath();
  };
  const stage = new Stage(canvas, {
    draw(ctx, w, h) {
      const v = view(w, h);
      ctx.fillStyle = '#fffaf0'; ctx.fillRect(0, 0, w, h);
      ctx.strokeStyle = 'rgba(38,120,140,0.16)'; ctx.lineWidth = 1; ctx.beginPath();
      for (let x = v.x % (20 * v.k); x < w; x += 20 * v.k) { ctx.moveTo(x, 0); ctx.lineTo(x, h); }
      for (let y = v.y % (20 * v.k); y < h; y += 20 * v.k) { ctx.moveTo(0, y); ctx.lineTo(w, y); }
      ctx.stroke();
      ctx.beginPath(); for (const p of result) for (const r of p) path(ctx, r, v);
      ctx.fillStyle = '#e9c9dc'; ctx.fill('evenodd');
      ctx.save(); ctx.clip('evenodd'); hatch(ctx, w, h); ctx.restore();
      if (mesh) {
        ctx.beginPath();
        for (const p of result) for (const t of triangulatePolygon(p)) path(ctx, t, v);
        ctx.strokeStyle = 'rgba(163,25,91,0.5)'; ctx.lineWidth = 0.7; ctx.stroke();
      }
      if (axis) {
        ctx.beginPath();
        for (const p of result) if (area([p]) > 30) for (const s of medialAxis(p, 3)) { ctx.moveTo(v.x + s.a[0] * v.k, v.y + s.a[1] * v.k); ctx.lineTo(v.x + s.b[0] * v.k, v.y + s.b[1] * v.k); }
        ctx.strokeStyle = '#17313b'; ctx.lineWidth = 1.6; ctx.stroke();
      }
      ctx.lineJoin = 'round';
      for (const [r, c] of [[A, '#1f5a78'], [B, '#7a5a12']] as const) { ctx.beginPath(); path(ctx, r, v); ctx.strokeStyle = c; ctx.lineWidth = 1.6; ctx.setLineDash([6, 4]); ctx.stroke(); ctx.setLineDash([]); }
      ctx.beginPath(); for (const p of result) for (const r of p) path(ctx, r, v);
      ctx.strokeStyle = '#a3195b'; ctx.lineWidth = 2.4; ctx.stroke();
      if (mark) for (const p of result) {
        if (area([p]) < 60) continue;
        const l = labelPoint(p, 0.5), x = v.x + l.x * v.k, y = v.y + l.y * v.k;
        ctx.beginPath(); ctx.arc(x, y, l.distance * v.k, 0, 7); ctx.strokeStyle = 'rgba(23,49,59,0.45)'; ctx.lineWidth = 1; ctx.stroke();
        ctx.beginPath(); ctx.moveTo(x - 5, y); ctx.lineTo(x + 5, y); ctx.moveTo(x, y - 5); ctx.lineTo(x, y + 5); ctx.strokeStyle = '#17313b'; ctx.lineWidth = 1.5; ctx.stroke();
      }
      for (const [r, c] of [[A, '#1f5a78'], [B, '#7a5a12']] as const) for (const p of r) { ctx.beginPath(); ctx.arc(v.x + p[0] * v.k, v.y + p[1] * v.k, 4.5, 0, 7); ctx.fillStyle = '#fffaf0'; ctx.fill(); ctx.strokeStyle = c; ctx.lineWidth = 2; ctx.stroke(); }
      chartFrame(ctx, w, h);
    },
    press(x, y) {
      const v = view(stage.width, stage.height);
      last = [(x - v.x) / v.k, (y - v.y) / v.k];
      held = null;
      let best = 18;
      ([B, A] as const).forEach((r, k) => r.forEach((p, i) => { const d = Math.hypot(v.x + p[0] * v.k - x, v.y + p[1] * v.k - y); if (d < best) { best = d; held = { s: k === 0 ? 1 : 0, i }; } }));
      if (!held) held = { s: 1, i: -1 };
      return true;
    },
    move(x, y) {
      const v = view(stage.width, stage.height), p: Pt = [(x - v.x) / v.k, (y - v.y) / v.k];
      if (!held) return;
      if (held.i < 0) B = B.map(q => [q[0] + p[0] - last[0], q[1] + p[1] - last[1]]);
      else (held.s === 0 ? A : B)[held.i] = p;
      last = p;
      compute();
    },
    release() { held = null; },
    key(k, shift) {
      const d: Record<string, Pt> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }, m = d[k];
      if (!m) return false;
      const s = shift ? 20 : 4;
      B = B.map(q => [q[0] + m[0] * s, q[1] + m[1] * s]);
      compute();
      return true;
    },
  });
  const again = (): void => { compute(); stage.redraw(); };
  const degenerate = (): void => {
    const s = (x: number, y: number, w: number, h: number): Pt[] => [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
    A = [...s(120, 100, 200, 200)]; B = [[320, 100], [320, 300], [220, 200], [420, 200]];
    again();
  };
  const side = el('div', {}, el('h2', {}, 'Overlay'), el('p', {}, 'Drag corners, even across each other. Every crossing is found exactly and snapped to a fine grid, so shared edges, touching corners and self-crossing rings all give valid polygons.'),
    choice('Result', [['union', 'Union'], ['intersection', 'Intersection'], ['difference', 'A minus B'], ['xor', 'Either, not both']] as const, 'intersection', v => { mode = v; again(); }),
    slider('Buffer', -40, 40, 1, 0, v => `${v}`, v => { dist = v; again(); }),
    el('div', { class: 'row' }, check('Triangulation', false, v => { mesh = v; stage.redraw(); }), check('Medial axis', false, v => { axis = v; stage.redraw(); }), check('Label point', true, v => { mark = v; stage.redraw(); })),
    el('div', { class: 'row' }, button('New shapes', () => { seed++; reset(); again(); }), button('Touching edges', degenerate)), info.node);
  reset(); compute();
  return { panel: canvas, side, show: () => stage.redraw() };
}

function hatch(ctx: CanvasRenderingContext2D, w: number, h: number): void {
  ctx.beginPath();
  for (let x = -h; x < w; x += 9) { ctx.moveTo(x, h); ctx.lineTo(x + h, 0); }
  ctx.strokeStyle = 'rgba(163,25,91,0.35)'; ctx.lineWidth = 1;
  ctx.stroke();
}
