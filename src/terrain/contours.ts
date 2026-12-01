import type { Dem } from './grid.js';

export interface Contour { level: number; closed: boolean; /** Grid coordinates; higher ground on the right as drawn (y down). */ points: [number, number][] }

/**
 * Marching squares. A corner counts as high when z >= level. Ambiguous cells are settled by the bilinear
 * saddle value (asymptotic decider), so contours never cross and match the bilinear surface's topology.
 */
export function contours(d: Dem, levels: readonly number[]): Contour[] {
  return levels.flatMap(l => trace(d, l));
}

function trace(d: Dem, level: number): Contour[] {
  const { w, h, z } = d;
  // Lattice edges: horizontal (x,y)-(x+1,y) is 2*(y*w+x); vertical (x,y)-(x,y+1) is that plus one.
  const next = new Map<number, number>(), prev = new Map<number, number>();
  const link = (a: number, b: number): void => { next.set(a, b); prev.set(b, a); };
  for (let y = 0; y + 1 < h; y++) for (let x = 0; x + 1 < w; x++) {
    const o = y * w + x, a = z[o]!, b = z[o + 1]!, c = z[o + w + 1]!, e = z[o + w]!;
    const m = (a >= level ? 1 : 0) | (b >= level ? 2 : 0) | (c >= level ? 4 : 0) | (e >= level ? 8 : 0);
    if (m === 0 || m === 15) continue;
    const top = 2 * o, right = 2 * (o + 1) + 1, bottom = 2 * (o + w), left = 2 * o + 1;
    switch (m) {
      case 1: link(top, left); break;
      case 2: link(right, top); break;
      case 3: link(right, left); break;
      case 4: link(bottom, right); break;
      case 6: link(bottom, top); break;
      case 7: link(bottom, left); break;
      case 8: link(left, bottom); break;
      case 9: link(top, bottom); break;
      case 11: link(right, bottom); break;
      case 12: link(left, right); break;
      case 13: link(top, right); break;
      case 14: link(left, top); break;
      default: {
        // Two opposite corners high. Joined through the middle when the saddle itself is high.
        const s = a + c - b - e, joined = (a * c - b * e) / s >= level;
        if (m === 5) {
          if (joined) { link(top, right); link(bottom, left); } else { link(top, left); link(bottom, right); }
        } else if (joined) { link(left, top); link(right, bottom); } else { link(right, top); link(left, bottom); }
      }
    }
  }
  const point = (id: number): [number, number] => {
    const o = id >> 1, x = o % w, y = (o - x) / w, vert = id & 1, a = z[o]!, b = z[vert ? o + w : o + 1]!, t = (level - a) / (b - a);
    return vert ? [x, y + t] : [x + t, y];
  };
  const out: Contour[] = [], done = new Set<number>();
  const run = (start: number, closed: boolean): void => {
    const points: [number, number][] = [];
    for (let id: number | undefined = start; id !== undefined && !done.has(id); id = next.get(id)) {
      done.add(id);
      const p = point(id), q = points[points.length - 1];
      // A contour through a lattice point meets several edges there; keep the point once.
      if (!q || q[0] !== p[0] || q[1] !== p[1]) points.push(p);
    }
    if (closed && points.length > 1 && points[0]![0] === points[points.length - 1]![0] && points[0]![1] === points[points.length - 1]![1]) points.pop();
    if (points.length >= (closed ? 3 : 2)) out.push({ level, closed, points });
  };
  for (const id of next.keys()) if (!prev.has(id)) run(id, false);
  for (const id of next.keys()) if (!done.has(id)) run(id, true);
  return out;
}

export function levelRange(d: Dem, interval: number): number[] {
  let lo = Infinity, hi = -Infinity;
  for (const v of d.z) { if (v < lo) lo = v; if (v > hi) hi = v; }
  const out: number[] = [];
  for (let l = Math.ceil(lo / interval) * interval; l <= hi; l += interval) out.push(l);
  return out;
}
