import { wrapDeg } from '../core/math.js';
import { overlayGrid } from '../geom/overlay.js';
import { GRID_LIMIT } from '../geom/noding.js';
import { densify, interpolate, Rotation } from '../geom/sphere.js';
import type { MultiPolygon, Pt, Ring } from '../geom/types.js';
import { openRing } from '../geom/types.js';

/** A longitude/latitude window in rotated degrees; `lon0` is its middle meridian. */
export interface Window { lon0: number; halfWidth: number; south: number; north: number }

const WORLD: Window = { lon0: 0, halfWidth: 180, south: -90, north: 90 };

/** Continuous longitudes along a ring, plus the closure through a pole when the ring goes round one. */
function unwrap(ring: readonly Pt[], lon0: number): Pt[] {
  const out: Pt[] = [];
  let x = lon0 + wrapDeg(ring[0]![0] - lon0), prev = ring[0]![0];
  for (const [lon, lat] of ring) {
    x += wrapDeg(lon - prev);
    prev = lon;
    out.push([x, lat]);
  }
  const total = x + wrapDeg(ring[0]![0] - prev) - out[0]![0];
  if (Math.abs(total) > 180) {
    // Interior lies to the left, so an eastward ring holds the north pole and a westward one the south.
    const pole = total > 0 ? 90 : -90;
    const end = out[0]![0] + (total > 0 ? 360 : -360);
    out.push([end, out[0]![1]], [end, pole], [out[0]![0], pole]);
  }
  return out;
}

/**
 * Cut spherical polygons (interior on the left of every ring, degrees) to a window. Rings are unrolled
 * onto the longitude/latitude plane, copied a turn either way, and intersected with the window by the
 * exact overlay, so poles, the antimeridian and rings whose "outside" is the interior all come out right.
 */
export function clipPolygon(rings: readonly Ring[], win: Window = WORLD): MultiPolygon {
  // The window is never wider than a turn, so this grid keeps 1e-5 degree (about 1 m) resolution.
  // A whole number of grid steps per turn makes copies of a ring meet exactly.
  const S = Math.floor((GRID_LIMIT * 0.95) / 1300);
  const g = (p: Pt): Pt => [Math.round((p[0] - win.lon0) * S), Math.round(p[1] * S)];
  const A: Ring[] = [];
  for (const r0 of rings) {
    const r = openRing(r0);
    if (r.length < 3) continue;
    const u = unwrap(r, win.lon0);
    let lo = Infinity, hi = -Infinity;
    for (const [x] of u) { lo = Math.min(lo, x); hi = Math.max(hi, x); }
    for (let k = -2; k <= 2; k++) {
      const d = 360 * k;
      if (hi + d < win.lon0 - win.halfWidth || lo + d > win.lon0 + win.halfWidth) continue;
      if (Math.max(Math.abs(hi + d - win.lon0), Math.abs(lo + d - win.lon0)) > 1290) continue;
      A.push(u.map(p => g([p[0] + d, p[1]])));
    }
  }
  const base = baseline(rings);
  if (!A.length && base >= 0) return [];
  const w0 = win.lon0 - win.halfWidth, w1 = win.lon0 + win.halfWidth;
  const B = [([[w0, win.south], [w1, win.south], [w1, win.north], [w0, win.north]] as Pt[]).map(g)];
  const res = overlayGrid(A, B, (a, b) => b === 1 && a > base).polygons;
  return res.map(p => p.map(r => r.map(q => [q[0] / S + win.lon0, q[1] / S] as Pt)));
}

/**
 * Winding number of exterior points. Each ring that goes round a pole adds one to everything on its
 * polar side, and a ring around neither pole that runs clockwise makes its outside interior.
 */
function baseline(rings: readonly Ring[]): number {
  let north = 0, south = 0;
  for (const r0 of rings) {
    const r = openRing(r0);
    let t = 0;
    for (let i = 0; i < r.length; i++) t += wrapDeg(r[(i + 1) % r.length]![0] - r[i]![0]);
    if (t > 180) north++;
    else if (t < -180) south++;
  }
  if (north + south > 0) return Math.max(0, north + south - 1);
  const u = rings.filter(r => r.length > 2).map(r => unwrap(openRing(r), 0));
  const outer = u.reduce((m, r) => Math.max(m, Math.abs(planar(r))), 0);
  const big = u.find(r => Math.abs(planar(r)) === outer);
  return big && planar(big) < 0 ? -1 : 0;
}

function planar(r: readonly Pt[]): number {
  let s = 0;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) s += r[j]![0] * r[i]![1] - r[i]![0] * r[j]![1];
  return s / 2;
}

/** Cut a line (degrees, already dense) to a window. */
export function clipLine(line: readonly Pt[], win: Window = WORLD): Pt[][] {
  const out: Pt[][] = [];
  if (!line.length) return out;
  const xs: Pt[] = [];
  let x = win.lon0 + wrapDeg(line[0]![0] - win.lon0), prev = line[0]![0];
  for (const [lon, lat] of line) { x += wrapDeg(lon - prev); prev = lon; xs.push([x, lat]); }
  let lo = Infinity, hi = -Infinity;
  for (const p of xs) { lo = Math.min(lo, p[0]); hi = Math.max(hi, p[0]); }
  const w0 = win.lon0 - win.halfWidth, w1 = win.lon0 + win.halfWidth;
  for (let k = Math.ceil((w0 - hi) / 360); k <= Math.floor((w1 - lo) / 360); k++) {
    let cur: Pt[] = [];
    for (let i = 0; i + 1 < xs.length; i++) {
      const a: Pt = [xs[i]![0] + 360 * k, xs[i]![1]], b: Pt = [xs[i + 1]![0] + 360 * k, xs[i + 1]![1]];
      // Liang-Barsky.
      let t0 = 0, t1 = 1, ok = true;
      const dx = b[0] - a[0], dy = b[1] - a[1];
      for (const [p, q] of [[-dx, a[0] - w0], [dx, w1 - a[0]], [-dy, a[1] - win.south], [dy, win.north - a[1]]] as const) {
        if (p === 0) { if (q < 0) ok = false; } else {
          const r = q / p;
          if (p < 0) t0 = Math.max(t0, r); else t1 = Math.min(t1, r);
        }
      }
      if (!ok || t0 > t1) { if (cur.length > 1) out.push(cur); cur = []; continue; }
      if (t0 > 0 || !cur.length) { if (cur.length > 1) out.push(cur); cur = [[a[0] + t0 * dx, a[1] + t0 * dy]]; }
      cur.push([a[0] + t1 * dx, a[1] + t1 * dy]);
      if (t1 < 1) { if (cur.length > 1) out.push(cur); cur = []; }
    }
    if (cur.length > 1) out.push(cur);
  }
  return out;
}

/**
 * Project a path with adaptive subdivision: each edge is split until its projected midpoint is within
 * `tol` of the chord. `along` says how to interpolate between two neighbouring points; `cap` means great circles except
 * along meridians and parallels, which is what a cap cut by its rim and seam consists of.
 */
export function resample(path: readonly Pt[], fwd: (lon: number, lat: number) => readonly [number, number], tol: number,
  along: 'great-circle' | 'linear' | 'cap', closed: boolean): [number, number][] {
  const out: [number, number][] = [];
  const mid = (a: Pt, b: Pt): Pt => along === 'linear' || (along === 'cap' && (Math.abs(a[1] - b[1]) < 1e-6 || Math.abs(a[0] - b[0]) < 1e-6)) ? [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] : interpolate(a, b, 0.5);
  const rec = (a: Pt, pa: readonly [number, number], b: Pt, pb: readonly [number, number], depth: number): void => {
    if (depth > 0) {
      const dx = pb[0] - pa[0], dy = pb[1] - pa[1], l = Math.hypot(dx, dy);
      // A short step that projects to a short chord needs no closer look.
      if (along !== 'cap' && l < 6 * tol && Math.abs(a[0] - b[0]) < 5 && Math.abs(a[1] - b[1]) < 5) { out.push([pb[0], pb[1]]); return; }
      const m = mid(a, b), pm = fwd(m[0], m[1]);
      const d = l < 1e-12 ? Math.hypot(pm[0] - pa[0], pm[1] - pa[1]) : Math.abs((pm[0] - pa[0]) * dy - (pm[1] - pa[1]) * dx) / l;
      // A midpoint far from the middle of the chord also shows strong non-linearity.
      const skew = Math.hypot(pm[0] - (pa[0] + pb[0]) / 2, pm[1] - (pa[1] + pb[1]) / 2);
      if (d > tol || skew > l * 0.35 + tol) {
        rec(a, pa, m, pm, depth - 1);
        rec(m, pm, b, pb, depth - 1);
        return;
      }
    }
    if (Number.isFinite(pb[0]) && Number.isFinite(pb[1])) out.push([pb[0], pb[1]]);
  };
  const n = path.length;
  if (!n) return out;
  const first = fwd(path[0]![0], path[0]![1]);
  if (Number.isFinite(first[0])) out.push([first[0], first[1]]);
  for (let i = 0; i + 1 < n || (closed && i < n); i++) {
    const a = path[i]!, b = path[(i + 1) % n]!;
    rec(a, fwd(a[0], a[1]), b, fwd(b[0], b[1]), 7);
  }
  if (closed && out.length > 1) out.pop();
  return out;
}

/** Rings turned so that a chosen point is at the map centre, with edges short enough for planar cutting. */
export function rotateRings(rings: readonly Ring[], rot: Rotation, step: number): Pt[][] {
  return rings.map(r => densify(openRing(r), step, true).map(p => rot.apply(p[0], p[1])));
}

/** Outline of a window in degrees, counter-clockwise. */
export function windowOutline(w: Window, step = 2): Pt[] {
  const out: Pt[] = [], x0 = w.lon0 - w.halfWidth, x1 = w.lon0 + w.halfWidth;
  const side = (ax: number, ay: number, bx: number, by: number): void => {
    const n = Math.max(1, Math.ceil(Math.max(Math.abs(bx - ax), Math.abs(by - ay)) / step));
    for (let i = 0; i < n; i++) out.push([ax + ((bx - ax) * i) / n, ay + ((by - ay) * i) / n]);
  };
  side(x0, w.south, x1, w.south); side(x1, w.south, x1, w.north); side(x1, w.north, x0, w.north); side(x0, w.north, x0, w.south);
  return out;
}

export { WORLD as WORLD_WINDOW };
