import type { Pt } from '../geom/types.js';

/** Clip a polyline to a box, returning the pieces inside. */
export function clipSegmentToBox(l: readonly Pt[], b: { x0: number; y0: number; x1: number; y1: number }): Pt[][] {
  const out: Pt[][] = [];
  let cur: Pt[] = [];
  const end = (): void => { if (cur.length > 1) out.push(cur); cur = []; };
  for (let i = 0; i + 1 < l.length; i++) {
    const [ax, ay] = l[i]!, [bx, by] = l[i + 1]!, dx = bx - ax, dy = by - ay;
    let t0 = 0, t1 = 1;
    let ok = true;
    const edge = (p: number, q: number): void => {
      if (p === 0) { if (q < 0) ok = false; return; }
      const r = q / p;
      if (p < 0) { if (r > t0) t0 = r; } else if (r < t1) t1 = r;
    };
    edge(-dx, ax - b.x0); edge(dx, b.x1 - ax); edge(-dy, ay - b.y0); edge(dy, b.y1 - ay);
    if (!ok || t0 > t1) { end(); continue; }
    if (t0 > 0 || !cur.length) { end(); cur = [[ax + t0 * dx, ay + t0 * dy]]; }
    cur.push(t1 === 1 ? l[i + 1]! : [ax + t1 * dx, ay + t1 * dy]);
    if (t1 < 1) end();
  }
  end();
  return out;
}
