export type Pt = readonly [number, number];
/** A closed ring without a repeated last point. */
export type Ring = readonly Pt[];
/** Outer ring first, then holes. */
export type Polygon = readonly Ring[];
export type MultiPolygon = readonly Polygon[];

export function ringArea(r: Ring): number {
  let s = 0;
  const n = r.length;
  if (n < 3) return 0;
  const [ox, oy] = r[0]!;
  for (let i = 1; i + 1 < n; i++) {
    const [ax, ay] = r[i]!, [bx, by] = r[i + 1]!;
    s += (ax - ox) * (by - oy) - (bx - ox) * (ay - oy);
  }
  return s / 2;
}

export function area(mp: MultiPolygon): number {
  let s = 0;
  for (const p of mp) p.forEach((r, i) => { s += (i === 0 ? 1 : -1) * Math.abs(ringArea(r)); });
  return s;
}

export interface Box { x0: number; y0: number; x1: number; y1: number }

export function boxOf(pts: Iterable<Pt>): Box {
  const b = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
  for (const [x, y] of pts) {
    if (x < b.x0) b.x0 = x;
    if (x > b.x1) b.x1 = x;
    if (y < b.y0) b.y0 = y;
    if (y > b.y1) b.y1 = y;
  }
  return b;
}

/** Drop a repeated closing point, if any. */
export function openRing(r: Ring): Ring {
  const n = r.length;
  return n > 1 && r[0]![0] === r[n - 1]![0] && r[0]![1] === r[n - 1]![1] ? r.slice(0, n - 1) : r;
}
