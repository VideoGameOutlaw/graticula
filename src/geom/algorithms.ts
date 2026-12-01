import { orient } from './predicates.js';
import { overlay } from './overlay.js';
import type { MultiPolygon, Polygon, Pt, Ring } from './types.js';
import { boxOf, openRing, ringArea } from './types.js';

/** +1 inside, 0 exactly on the boundary, -1 outside. Exact. */
export function pointInRing(r: Ring, x: number, y: number): number {
  let c = false;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const [ax, ay] = r[j]!, [bx, by] = r[i]!;
    if ((ay > y && by > y) || (ay < y && by < y)) continue;
    const o = orient(ax, ay, bx, by, x, y);
    if (o === 0 && x >= Math.min(ax, bx) && x <= Math.max(ax, bx)) return 0;
    if (ay > y !== by > y && (by > ay ? o > 0 : o < 0)) c = !c;
  }
  return c ? 1 : -1;
}

export function pointInPolygon(p: Polygon, x: number, y: number): number {
  if (!p.length) return -1;
  const s = pointInRing(p[0]!, x, y);
  if (s <= 0) return s;
  for (let i = 1; i < p.length; i++) {
    const h = pointInRing(p[i]!, x, y);
    if (h >= 0) return h === 0 ? 0 : -1;
  }
  return 1;
}

/** Convex hull, counter-clockwise, without collinear points. */
export function convexHull(points: readonly Pt[]): Pt[] {
  const s = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const half = (src: readonly Pt[]): Pt[] => {
    const h: Pt[] = [];
    for (const p of src) {
      while (h.length >= 2 && orient(...h[h.length - 2]!, ...h[h.length - 1]!, ...p) <= 0) h.pop();
      h.push(p);
    }
    h.pop();
    return h;
  };
  if (s.length < 2) return s;
  return [...half(s), ...half(s.reverse())];
}

/** Circle approximated by a polygon through points at the radius. */
function disc(x: number, y: number, r: number, n: number): Pt[] {
  return Array.from({ length: n }, (_, i) => [x + r * Math.cos((2 * Math.PI * i) / n), y + r * Math.sin((2 * Math.PI * i) / n)]);
}

/** Capsule around a segment, counter-clockwise; its arc points match those of `disc`. */
function capsule(a: Pt, b: Pt, r: number, n: number): Pt[] {
  return convexHull([...disc(a[0], a[1], r, n), ...disc(b[0], b[1], r, n)]);
}

/** Buffer of lines: union of one capsule per segment. */
export function bufferLines(lines: readonly (readonly Pt[])[], r: number, segments = 32): MultiPolygon {
  if (!(r > 0)) throw new RangeError('buffer distance must be positive for lines');
  const parts: Polygon[] = [];
  for (const l of lines) {
    if (l.length === 1) parts.push([disc(l[0]![0], l[0]![1], r, segments)]);
    for (let i = 0; i + 1 < l.length; i++) parts.push([capsule(l[i]!, l[i + 1]!, r, segments)]);
  }
  return overlay(parts, [], 'union', { rule: 'nonzero' });
}

/** Polygon buffer with round joins. A negative distance erodes. Arcs are inscribed, with error r(1 - cos(pi/segments)). */
export function buffer(mp: MultiPolygon, r: number, segments = 32): MultiPolygon {
  const clean = overlay(mp, [], 'union');
  if (r === 0 || !clean.length) return clean;
  const lines = clean.flatMap(p => p.map(k => [...k, k[0]!]));
  const edge = bufferLines(lines, Math.abs(r), segments);
  return overlay(clean, edge, r > 0 ? 'union' : 'difference');
}

/** Pole of inaccessibility: the interior point farthest from the boundary, to within `precision`. */
export function labelPoint(p: Polygon, precision: number): { x: number; y: number; distance: number } {
  const b = boxOf(p[0]!), rings = p.map(openRing);
  const dist = (x: number, y: number): number => {
    let m = Infinity;
    for (const r of rings) for (let i = 0, j = r.length - 1; i < r.length; j = i++) m = Math.min(m, segmentDistance2(r[j]!, r[i]!, x, y));
    return (pointInPolygon(p, x, y) > 0 ? 1 : -1) * Math.sqrt(m);
  };
  const size = Math.min(b.x1 - b.x0, b.y1 - b.y0);
  if (!(size > 0)) return { x: b.x0, y: b.y0, distance: 0 };
  interface Cell { x: number; y: number; h: number; d: number; max: number }
  const cell = (x: number, y: number, h: number): Cell => {
    const d = dist(x, y);
    return { x, y, h, d, max: d + h * Math.SQRT2 };
  };
  const h0 = size / 2;
  const heap: Cell[] = [];
  const push = (c: Cell): void => {
    let i = heap.push(c) - 1;
    while (i > 0 && heap[(i - 1) >> 1]!.max < c.max) { heap[i] = heap[(i - 1) >> 1]!; i = (i - 1) >> 1; }
    heap[i] = c;
  };
  const pop = (): Cell => {
    const top = heap[0]!, c = heap.pop()!;
    if (heap.length) {
      let i = 0;
      for (;;) {
        let k = 2 * i + 1;
        if (k >= heap.length) break;
        if (k + 1 < heap.length && heap[k + 1]!.max > heap[k]!.max) k++;
        if (heap[k]!.max <= c.max) break;
        heap[i] = heap[k]!; i = k;
      }
      heap[i] = c;
    }
    return top;
  };
  for (let x = b.x0; x < b.x1; x += size) for (let y = b.y0; y < b.y1; y += size) push(cell(x + h0, y + h0, h0));
  let best = cell((b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2, 0);
  while (heap.length) {
    const c = pop();
    if (c.d > best.d) best = c;
    if (c.max - best.d <= precision) break;
    const h = c.h / 2;
    for (const sx of [-1, 1]) for (const sy of [-1, 1]) push(cell(c.x + sx * h, c.y + sy * h, h));
  }
  return { x: best.x, y: best.y, distance: best.d };
}

export function segmentDistance2(a: Pt, b: Pt, x: number, y: number): number {
  const dx = b[0] - a[0], dy = b[1] - a[1], l = dx * dx + dy * dy;
  const t = l === 0 ? 0 : Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / l));
  return (a[0] + t * dx - x) ** 2 + (a[1] + t * dy - y) ** 2;
}

export function centroid(p: Polygon): Pt {
  let sx = 0, sy = 0, sa = 0;
  const [ox, oy] = p[0]![0]!;
  p.forEach((r, k) => {
    let ax = 0, ay = 0, a = 0;
    for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
      const x0 = r[j]![0] - ox, y0 = r[j]![1] - oy, x1 = r[i]![0] - ox, y1 = r[i]![1] - oy, c = x0 * y1 - x1 * y0;
      ax += (x0 + x1) * c; ay += (y0 + y1) * c; a += c;
    }
    const s = (k === 0 ? 1 : -1) * (Math.sign(ringArea(r)) || 1);
    sx += s * ax; sy += s * ay; sa += s * a;
  });
  return sa === 0 ? [ox, oy] : [ox + sx / (3 * sa), oy + sy / (3 * sa)];
}
