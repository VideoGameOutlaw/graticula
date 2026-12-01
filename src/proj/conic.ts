import { DEG, tauf, taupf } from '../core/math.js';
import { authalicQ, latitudeFromMeridian, latitudeFromQ, meridianDistance } from '../geodesy/auxlat.js';
import { Ellipsoid, SPHERE } from '../geodesy/ellipsoid.js';
import type { Cut, Params, Raw, XY } from './types.js';

const H = Math.PI / 2;
const unit = (e: Ellipsoid): Ellipsoid => new Ellipsoid(1, e.f);
const rect = (lat0: number, lat1: number): Cut => ({ kind: 'rect', lat0, lat1 });

function polarToLonLat(x: number, y: number, rho0: number, n: number): { rho: number; lam: number } | null {
  const s = Math.sign(n);
  const dy = rho0 - y;
  const rho = s * Math.hypot(x, dy);
  const lam = Math.atan2(s * x, s * dy) / n;
  return Math.abs(lam) > Math.PI + 1e-9 ? null : { rho, lam };
}

function parallels(p: Params): [number, number] {
  const a = (p.lat1 ?? 25) * DEG, b = (p.lat2 ?? 55) * DEG;
  if (Math.abs(a + b) < 1e-9) throw new RangeError('standard parallels must not be symmetric about the equator');
  return [a, b];
}

/** Lambert conformal conic with two standard parallels, ellipsoidal. */
export function lambertConformalConic(p: Params): Raw {
  const e = p.ellipsoid ?? SPHERE, u = unit(e);
  const [p1, p2] = parallels(p), p0 = (p.lat0 ?? 40) * DEG;
  const m = (f: number): number => u.nu(Math.sin(f)) * Math.cos(f);
  const psi = (f: number): number => Math.asinh(taupf(Math.tan(f), e.es));
  const n = Math.abs(p1 - p2) < 1e-10 ? Math.sin(p1) : Math.log(m(p1) / m(p2)) / (psi(p2) - psi(p1));
  const F = (m(p1) / n) * Math.exp(n * psi(p1));
  const rho = (f: number): number => F * Math.exp(-n * psi(f));
  const r0 = rho(p0);
  return {
    property: 'conformal', cut: n > 0 ? rect(-60, 90) : rect(-90, 60),
    fwd: (l, f): XY => {
      const r = Math.abs(f) > H - 1e-12 ? (f * n > 0 ? 0 : NaN) : rho(f);
      return [r * Math.sin(n * l), r0 - r * Math.cos(n * l)];
    },
    inv: (x, y) => {
      const q = polarToLonLat(x, y, r0, n);
      if (!q) return null;
      if (q.rho === 0) return [0, Math.sign(n) * H];
      return [q.lam, Math.atan(tauf(Math.sinh(-Math.log(q.rho / F) / n), e.es))];
    },
  };
}

/** Albers equal-area conic, ellipsoidal. */
export function albers(p: Params): Raw {
  const e = p.ellipsoid ?? SPHERE, u = unit(e);
  const [p1, p2] = parallels(p), p0 = (p.lat0 ?? 40) * DEG;
  const m = (f: number): number => u.nu(Math.sin(f)) * Math.cos(f);
  const q = (f: number): number => authalicQ(u, Math.sin(f));
  const n = Math.abs(p1 - p2) < 1e-10 ? Math.sin(p1) : (m(p1) ** 2 - m(p2) ** 2) / (q(p2) - q(p1));
  const C = m(p1) ** 2 + n * q(p1);
  const rho = (f: number): number => Math.sqrt(Math.max(0, C - n * q(f))) / n;
  const r0 = rho(p0), qp = authalicQ(u, 1);
  return {
    property: 'equal-area', cut: rect(-90, 90),
    fwd: (l, f): XY => {
      const r = rho(f);
      return [r * Math.sin(n * l), r0 - r * Math.cos(n * l)];
    },
    inv: (x, y) => {
      const t = polarToLonLat(x, y, r0, n);
      if (!t) return null;
      const qq = (C - t.rho * t.rho * n * n) / n;
      return Math.abs(qq) > qp * (1 + 1e-12) ? null : [t.lam, latitudeFromQ(u, qq)];
    },
  };
}

/** Equidistant conic, ellipsoidal. */
export function equidistantConic(p: Params): Raw {
  const e = p.ellipsoid ?? SPHERE, u = unit(e);
  const [p1, p2] = parallels(p), p0 = (p.lat0 ?? 40) * DEG;
  const m = (f: number): number => u.nu(Math.sin(f)) * Math.cos(f);
  const M = (f: number): number => meridianDistance(u, f);
  const n = Math.abs(p1 - p2) < 1e-10 ? Math.sin(p1) : (m(p1) - m(p2)) / (M(p2) - M(p1));
  const G = m(p1) / n + M(p1), r0 = G - M(p0), Mp = M(H);
  return {
    property: 'equidistant', cut: rect(-90, 90),
    fwd: (l, f): XY => {
      const r = G - M(f);
      return [r * Math.sin(n * l), r0 - r * Math.cos(n * l)];
    },
    inv: (x, y) => {
      const t = polarToLonLat(x, y, r0, n);
      if (!t) return null;
      const mm = G - t.rho;
      return Math.abs(mm) > Mp * (1 + 1e-12) ? null : [t.lam, latitudeFromMeridian(u, mm)];
    },
  };
}

/** Bonne pseudoconic equal-area projection, ellipsoidal. lat1 = 90 gives Werner. */
export function bonne(p: Params): Raw {
  const e = p.ellipsoid ?? SPHERE, u = unit(e), p1 = (p.lat1 ?? 45) * DEG;
  if (Math.abs(p1) < 1e-6) throw new RangeError('the Bonne parallel must not be the equator');
  const m = (f: number): number => (Math.abs(f) > H - 1e-12 ? 0 : u.nu(Math.sin(f)) * Math.cos(f));
  const M = (f: number): number => meridianDistance(u, f);
  const cot = Math.abs(p1) > H - 1e-12 ? 0 : m(p1) / Math.sin(p1);
  const M1 = M(p1), Mp = M(H);
  return {
    property: 'equal-area', cut: rect(-90, 90),
    fwd: (l, f): XY => {
      const r = cot + M1 - M(f);
      const E = Math.abs(r) < 1e-12 ? 0 : (m(f) * l) / r;
      return [r * Math.sin(E), cot - r * Math.cos(E)];
    },
    inv: (x, y) => {
      const s = Math.sign(p1);
      const r = s * Math.hypot(x, cot - y);
      const mm = cot + M1 - r;
      if (Math.abs(mm) > Mp * (1 + 1e-12)) return null;
      const f = latitudeFromMeridian(u, mm), c = m(f);
      if (c < 1e-12) return [0, f];
      const l = (r * Math.atan2(s * x, s * (cot - y))) / c;
      return Math.abs(l) > Math.PI + 1e-9 ? null : [l, f];
    },
  };
}
