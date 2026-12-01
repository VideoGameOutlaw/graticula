import { Triangulation } from './cdt.js';
import type { Box, Polygon, Pt } from './types.js';
import { openRing } from './types.js';
import { pointInPolygon } from './algorithms.js';

/** Keep the part of a convex polygon closer to site p than to site q. */
function clipBisector(poly: Pt[], p: Pt, q: Pt): Pt[] {
  const nx = q[0] - p[0], ny = q[1] - p[1], c = ((p[0] + q[0]) * nx + (p[1] + q[1]) * ny) / 2;
  const out: Pt[] = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]!, b = poly[(i + 1) % poly.length]!;
    const da = a[0] * nx + a[1] * ny - c, db = b[0] * nx + b[1] * ny - c;
    if (da <= 0) out.push(a);
    if ((da < 0 && db > 0) || (da > 0 && db < 0)) {
      const t = da / (da - db);
      out.push([a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])]);
    }
  }
  return out;
}

/** Voronoi cells clipped to a box, one per input point (duplicates share a cell). */
export function voronoi(points: readonly Pt[], box: Box): Pt[][] {
  const t = new Triangulation(points), nb = t.neighbours();
  const frame: Pt[] = [[box.x0, box.y0], [box.x1, box.y0], [box.x1, box.y1], [box.x0, box.y1]];
  const collinear = t.triangleCount === 0;
  const cells = t.x.map((x, v) => {
    const p: Pt = [x, t.y[v]!];
    let poly = frame;
    for (const u of collinear ? t.x.map((_, i) => i).filter(i => i !== v) : nb[v]!) poly = clipBisector(poly, p, [t.x[u]!, t.y[u]!]);
    return poly;
  });
  return points.map((_, i) => cells[t.vertexOf[i]!]!);
}

export function circumcentre(a: Pt, b: Pt, c: Pt): Pt {
  const bx = b[0] - a[0], by = b[1] - a[1], cx = c[0] - a[0], cy = c[1] - a[1];
  const d = 2 * (bx * cy - by * cx), bl = bx * bx + by * by, cl = cx * cx + cy * cy;
  return [a[0] + (cy * bl - by * cl) / d, a[1] + (bx * cl - cx * bl) / d];
}

export interface MedialSegment { a: Pt; b: Pt; ra: number; rb: number }

/**
 * Approximate medial axis: Voronoi edges of boundary samples that lie inside the polygon, pruned where
 * the two generating samples subtend less than `minAngle` degrees at the axis (boundary noise).
 */
export function medialAxis(poly: Polygon, spacing: number, minAngle = 50): MedialSegment[] {
  const pts: Pt[] = [];
  for (const r0 of poly) {
    const r = openRing(r0);
    for (let i = 0; i < r.length; i++) {
      const a = r[i]!, b = r[(i + 1) % r.length]!, n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / spacing));
      for (let k = 0; k < n; k++) pts.push([a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n]);
    }
  }
  const t = new Triangulation(pts), at = (v: number): Pt => [t.x[v]!, t.y[v]!];
  const centre = new Map<number, { c: Pt; r: number; ok: boolean }>();
  const info = (u: number): { c: Pt; r: number; ok: boolean } | null => {
    const k = [0, 1, 2].map(i => t.tri[3 * u + i]!);
    if (k.some(v => v < 0)) return null;
    let e = centre.get(u);
    if (!e) {
      const c = circumcentre(at(k[0]!), at(k[1]!), at(k[2]!)), p = at(k[0]!);
      e = { c, r: Math.hypot(c[0] - p[0], c[1] - p[1]), ok: pointInPolygon(poly, c[0], c[1]) > 0 };
      centre.set(u, e);
    }
    return e;
  };
  const out: MedialSegment[] = [];
  for (let u = 0; u < t.triangleCount; u++) {
    const e = info(u);
    if (!e || !e.ok) continue;
    for (let k = 0; k < 3; k++) {
      const n = t.nbr[3 * u + k]!;
      if (n < u) continue;
      const f = info(n);
      if (!f || !f.ok) continue;
      const p = at(t.tri[3 * u + ((k + 1) % 3)]!), q = at(t.tri[3 * u + ((k + 2) % 3)]!);
      const r = (e.r + f.r) / 2, half = Math.hypot(p[0] - q[0], p[1] - q[1]) / 2;
      if (2 * Math.asin(Math.min(1, half / r)) * (180 / Math.PI) < minAngle) continue;
      if (Math.hypot(e.c[0] - f.c[0], e.c[1] - f.c[1]) < spacing * 1e-9) continue;
      out.push({ a: e.c, b: f.c, ra: e.r, rb: f.r });
    }
  }
  return out;
}
