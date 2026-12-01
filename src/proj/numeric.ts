import { DEG, RAD, wrapDeg } from '../core/math.js';
import type { Projection, XY } from './types.js';

/** Solve fwd(lam, phi) = (x, y) by damped Newton with a numerical Jacobian; null if it does not converge. */
export function newtonInverse(fwd: (l: number, p: number) => XY, x: number, y: number, l0: number, p0: number,
  tol = 1e-13): XY | null {
  let l = l0, p = p0;
  const at = (a: number, b: number): [number, number, number] => {
    const q = fwd(a, b);
    const dx = q[0] - x, dy = q[1] - y;
    return [dx, dy, Math.hypot(dx, dy)];
  };
  let r = at(l, p);
  for (let it = 0; it < 60 && r[2] > tol; it++) {
    const h = 1e-6;
    const a = fwd(l + h, p), b = fwd(l - h, p), c = fwd(l, Math.min(p + h, Math.PI / 2)), d = fwd(l, Math.max(p - h, -Math.PI / 2));
    const hp = Math.min(p + h, Math.PI / 2) - Math.max(p - h, -Math.PI / 2);
    const xl = (a[0] - b[0]) / (2 * h), yl = (a[1] - b[1]) / (2 * h), xp = (c[0] - d[0]) / hp, yp = (c[1] - d[1]) / hp;
    const det = xl * yp - xp * yl;
    if (!(Math.abs(det) > 1e-14)) { p += p > 0 ? -1e-5 : 1e-5; r = at(l, p); continue; }
    const dl = (r[0] * yp - xp * r[1]) / det, dp = (xl * r[1] - r[0] * yl) / det;
    let t = Math.min(1, 1 / Math.max(Math.abs(dl), Math.abs(dp), 1e-300));
    let ok = false;
    for (let k = 0; k < 24; k++, t /= 2) {
      const nl = l - t * dl, np = Math.max(-Math.PI / 2, Math.min(Math.PI / 2, p - t * dp));
      const nr = at(nl, np);
      if (nr[2] < r[2]) { l = nl; p = np; r = nr; ok = true; break; }
    }
    if (!ok) break;
  }
  return r[2] < Math.max(tol, 1e-10) ? [l, p] : null;
}

/** Bisection-safeguarded Newton for a monotone scalar function on [lo, hi]. */
export function solve(f: (x: number) => number, df: (x: number) => number, lo: number, hi: number, x0: number): number {
  let x = x0;
  for (let i = 0; i < 100; i++) {
    const v = f(x);
    if (v > 0) hi = x; else lo = x;
    let nx = x - v / df(x);
    if (!(nx > lo && nx < hi)) nx = (lo + hi) / 2;
    if (Math.abs(nx - x) <= 4e-16 * Math.max(1, Math.abs(nx))) return nx;
    x = nx;
  }
  return x;
}

export interface Distortion {
  /** Scale along the meridian and the parallel. */
  h: number; k: number;
  /** Tissot semi-axes, areal scale and maximum angular deformation in degrees. */
  a: number; b: number; areal: number; omega: number;
  /** Grid convergence: angle from grid north to true north's image, clockwise positive (degrees). */
  convergence: number;
  /** Jacobian per metre on the ellipsoid: [dx/dE, dx/dN, dy/dE, dy/dN]. */
  jacobian: readonly [number, number, number, number];
}

/** Local distortion by Richardson-extrapolated central differences. */
export function distortion(p: Projection, lon: number, lat: number): Distortion {
  const e = p.ellipsoid, s = Math.sin(lat * DEG), c = Math.cos(lat * DEG);
  const mE = e.nu(s) * c * DEG, mN = e.rho(s) * DEG;
  const diff = (dl: number, dp: number): XY => {
    const d = (h: number): XY => {
      const a = p.forward(lon + dl * h, lat + dp * h), b = p.forward(lon - dl * h, lat - dp * h);
      return [(a[0] - b[0]) / (2 * h), (a[1] - b[1]) / (2 * h)];
    };
    const h = 1e-3, u = d(h), v = d(h / 2);
    return [(4 * v[0] - u[0]) / 3, (4 * v[1] - u[1]) / 3];
  };
  const el = diff(1, 0), ep = diff(0, 1);
  const j: [number, number, number, number] = [el[0] / mE, ep[0] / mN, el[1] / mE, ep[1] / mN];
  const k = Math.hypot(j[0], j[2]), h = Math.hypot(j[1], j[3]);
  const areal = Math.abs(j[0] * j[3] - j[1] * j[2]);
  const sum = Math.sqrt(Math.max(0, h * h + k * k + 2 * areal)), dif = Math.sqrt(Math.max(0, h * h + k * k - 2 * areal));
  const a = (sum + dif) / 2, b = (sum - dif) / 2;
  return {
    h, k, a, b, areal, omega: 2 * Math.asin(Math.min(1, sum === 0 ? 0 : dif / sum)) * RAD,
    convergence: wrapDeg(Math.atan2(-j[1], j[3]) * RAD), jacobian: j,
  };
}

/** Outline of the Tissot indicatrix for a circle of the given radius in metres, in map coordinates. */
export function tissot(p: Projection, lon: number, lat: number, radius: number, n = 48): XY[] {
  const d = distortion(p, lon, lat), [x0, y0] = p.forward(lon, lat), j = d.jacobian;
  const out: XY[] = [];
  for (let i = 0; i < n; i++) {
    const t = (i / n) * 2 * Math.PI, ce = radius * Math.cos(t), cn = radius * Math.sin(t);
    out.push([x0 + j[0] * ce + j[1] * cn, y0 + j[2] * ce + j[3] * cn]);
  }
  return out;
}
