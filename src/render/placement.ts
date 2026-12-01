import type { Pt } from '../geom/types.js';

/** One glyph of a placed label, in screen pixels. */
export interface Glyph { text: string; x: number; y: number; angle: number; width: number }

export interface LabelCandidate {
  /** Stable identity across tiles and zooms. */
  key: string;
  text: string; size: number; priority: number;
  /** Screen anchor for a point label, or the screen path to write along. */
  anchor?: Pt; path?: Pt[];
  /** Distance kept free on each side of the anchor for its marker. */
  gap?: number;
  /** Point labels try these sides in turn. */
  sides?: readonly Side[];
  layer: string;
}

export type Side = 'right' | 'left' | 'above' | 'below' | 'centre';
export interface PlacedLabel { candidate: LabelCandidate; glyphs: Glyph[]; side: Side | null; boxes: Circle[] }
export interface Circle { x: number; y: number; r: number; /** A label may touch its own marker. */ owner?: string }
export type Measure = (text: string, size: number) => number;

/** Grid of circles; labels are covered by circles so that rotated and curved text test alike. */
export class CollisionGrid {
  private readonly cells = new Map<number, Circle[]>();
  constructor(private readonly cell = 48) {}
  private span(c: Circle, f: (l: Circle[]) => boolean, make: boolean): boolean {
    const x1 = Math.floor((c.x + c.r) / this.cell), y1 = Math.floor((c.y + c.r) / this.cell);
    for (let x = Math.floor((c.x - c.r) / this.cell); x <= x1; x++) for (let y = Math.floor((c.y - c.r) / this.cell); y <= y1; y++) {
      const k = (x + 32768) * 65536 + y + 32768;
      let l = this.cells.get(k);
      if (!l) { if (!make) continue; l = []; this.cells.set(k, l); }
      if (f(l)) return true;
    }
    return false;
  }

  hits(cs: readonly Circle[], owner?: string): boolean {
    return cs.some(c => this.span(c, l => l.some(o => (o.owner === undefined || o.owner !== owner) && (o.x - c.x) ** 2 + (o.y - c.y) ** 2 < (o.r + c.r) ** 2), false));
  }

  add(cs: readonly Circle[]): void {
    for (const c of cs) this.span(c, l => { l.push(c); return false; }, true);
  }
}

/** Circles covering a horizontal text box centred at (x, y). */
function cover(x: number, y: number, w: number, h: number): Circle[] {
  const r = h * 0.56, n = Math.max(1, Math.ceil(w / (h * 0.9))), out: Circle[] = [];
  for (let i = 0; i < n; i++) out.push({ x: x - w / 2 + (w * (i + 0.5)) / n, y, r });
  return out;
}

/**
 * Set text along a path, centred on `at` (distance from the start). Null when the text does not fit or the path bends
 * more than `maxTurn` radians between neighbouring glyphs. Text is flipped to read left to right.
 */
export function alongPath(path: readonly Pt[], text: string, size: number, measure: Measure, at: number, maxTurn = 0.45): Glyph[] | null {
  const cum = [0];
  for (let i = 1; i < path.length; i++) cum.push(cum[i - 1]! + Math.hypot(path[i]![0] - path[i - 1]![0], path[i]![1] - path[i - 1]![1]));
  const chars = [...text], widths = chars.map(c => measure(c, size)), total = widths.reduce((s, w) => s + w, 0), len = cum[cum.length - 1]!;
  const s = at - total / 2;
  if (s < 0 || s + total > len) return null;
  const locate = (d: number): { x: number; y: number; a: number } => {
    let lo = 0, hi = cum.length - 2;
    while (lo < hi) { const m = (lo + hi + 1) >> 1; if (cum[m]! <= d) lo = m; else hi = m - 1; }
    const a = path[lo]!, b = path[lo + 1]!, l = cum[lo + 1]! - cum[lo]! || 1, t = (d - cum[lo]!) / l;
    return { x: a[0] + t * (b[0] - a[0]), y: a[1] + t * (b[1] - a[1]), a: Math.atan2(b[1] - a[1], b[0] - a[0]) };
  };
  const p0 = locate(s), p1 = locate(s + total);
  if (p1.x < p0.x) {
    return alongPathForward([...path].reverse(), chars, widths, len - at - total / 2, maxTurn);
  }
  return alongPathForward(path, chars, widths, s, maxTurn);
}

function alongPathForward(path: readonly Pt[], chars: string[], widths: number[], start: number, maxTurn: number): Glyph[] | null {
  const out: Glyph[] = [];
  let i = 0, done = 0, d = start, prev: number | null = null;
  const point = (dist: number): Pt => {
    for (;;) {
      const a = path[i]!, b = path[i + 1]!, l = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (dist <= done + l || i + 2 >= path.length) {
        const t = l === 0 ? 0 : (dist - done) / l;
        return [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])];
      }
      done += l; i++;
    }
  };
  for (let k = 0; k < chars.length; k++) {
    const a = point(d), b = point(d + widths[k]!), angle = Math.atan2(b[1] - a[1], b[0] - a[0]);
    if (prev !== null) {
      const turn = Math.abs(((angle - prev + 3 * Math.PI) % (2 * Math.PI)) - Math.PI);
      if (turn > maxTurn) return null;
    }
    prev = angle;
    out.push({ text: chars[k]!, x: (a[0] + b[0]) / 2, y: (a[1] + b[1]) / 2, angle, width: widths[k]! });
    d += widths[k]!;
  }
  return out;
}

export interface PlacementMemory { /** Side chosen last time for each label shown. */ shown: Map<string, Side | null> }

export interface PlacementOptions { width: number; height: number; padding?: number }

/**
 * Greedy placement by priority. Labels shown in the previous frame go first among equals and keep their side while it still
 * fits, so small moves and zooms do not make labels swap.
 */
export function placeLabels(cands: readonly LabelCandidate[], measure: (text: string, size: number, c: LabelCandidate) => number, opt: PlacementOptions, memory: PlacementMemory,
  blockers: readonly Circle[] = []): PlacedLabel[] {
  const pad = opt.padding ?? 1.5, grid = new CollisionGrid(), out: PlacedLabel[] = [], done = new Set<string>();
  grid.add(blockers);
  const was = (c: LabelCandidate): number => (memory.shown.has(c.key) ? 0 : 1);
  const order = [...cands].sort((a, b) => a.priority - b.priority || was(a) - was(b) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  // Markers are always drawn, so labels must keep clear of all of them.
  for (const c of order) if (c.anchor && c.gap) grid.add([{ x: c.anchor[0], y: c.anchor[1], r: c.gap * 0.8, owner: c.key }]);
  for (const c of order) {
    if (done.has(c.key)) continue;
    let placed: PlacedLabel | null = null;
    if (c.path) {
      let len = 0;
      for (let i = 1; i < c.path.length; i++) len += Math.hypot(c.path[i]![0] - c.path[i - 1]![0], c.path[i]![1] - c.path[i - 1]![1]);
      for (const f of [0.5, 0.35, 0.65, 0.2, 0.8]) {
        const g = alongPath(c.path, c.text, c.size, (t, s) => measure(t, s, c), len * f);
        if (!g) continue;
        const boxes = g.map(q => ({ x: q.x, y: q.y, r: c.size * 0.52 + pad }));
        if (!onScreen(boxes, opt) || grid.hits(boxes)) continue;
        placed = { candidate: c, glyphs: g, side: null, boxes };
        break;
      }
    } else if (c.anchor) {
      const w = measure(c.text, c.size, c), [x, y] = c.anchor, gap = c.gap ?? 0, sides = [...(c.sides ?? ['centre'])], last = memory.shown.get(c.key);
      if (last && sides.includes(last)) sides.sort((a, b) => (a === last ? -1 : b === last ? 1 : 0));
      for (const side of sides) {
        const cx = side === 'right' ? x + gap + w / 2 + 2 : side === 'left' ? x - gap - w / 2 - 2 : x;
        const cy = side === 'above' ? y - gap - c.size * 0.6 : side === 'below' ? y + gap + c.size * 0.6 : y;
        const boxes = cover(cx, cy, w, c.size).map(b => ({ ...b, r: b.r + pad }));
        if (!onScreen(boxes, opt) || grid.hits(boxes, c.key)) continue;
        placed = { candidate: c, glyphs: [{ text: c.text, x: cx, y: cy, angle: 0, width: w }], side, boxes };
        break;
      }
    }
    if (!placed) continue;
    done.add(c.key);
    grid.add(placed.boxes);
    out.push(placed);
  }
  memory.shown = new Map(out.map(p => [p.candidate.key, p.side]));
  return out;
}

function onScreen(cs: readonly Circle[], o: PlacementOptions): boolean {
  return cs.every(c => c.x - c.r >= 0 && c.y - c.r >= 0 && c.x + c.r <= o.width && c.y + c.r <= o.height);
}
