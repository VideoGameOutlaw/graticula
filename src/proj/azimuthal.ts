import { DEG, RAD, tauf, taupf } from '../core/math.js';
import { authalicQ, latitudeFromQ } from '../geodesy/auxlat.js';
import { Ellipsoid, SPHERE } from '../geodesy/ellipsoid.js';
import { Geodesic } from '../geodesy/geodesic.js';
import type { Params, Property, Raw, XY } from './types.js';

const H = Math.PI / 2;
const unit = (e: Ellipsoid): Ellipsoid => new Ellipsoid(1, e.f);

/** Spherical azimuthal projection from its radial law r(c) and the inverse c(r). */
function spherical(p: Params, property: Property, radius: number, r: (c: number) => number,
  ci: (r: number) => number): Raw {
  const p0 = (p.lat0 ?? 0) * DEG, s0 = Math.sin(p0), c0 = Math.cos(p0);
  return {
    property, cut: { kind: 'cap', radius },
    fwd: (l, f): XY => {
      const s = Math.sin(f), c = Math.cos(f), cl = Math.cos(l);
      const x = c * Math.sin(l), y = c0 * s - s0 * c * cl, z = s0 * s + c0 * c * cl;
      const h = Math.hypot(x, y), d = Math.atan2(h, z);
      if (d > radius * DEG + 1e-9) return [NaN, NaN];
      const k = h < 1e-300 ? 0 : r(d) / h;
      return [k * x, k * y];
    },
    inv: (x, y) => {
      const h = Math.hypot(x, y), c = ci(h);
      if (!(c <= radius * DEG + 1e-9)) return null;
      if (h === 0) return [0, p0];
      const sc = Math.sin(c), cc = Math.cos(c), ux = (x / h) * sc, uy = (y / h) * sc;
      const z = cc * s0 + uy * c0, w = cc * c0 - uy * s0;
      return [Math.atan2(ux, w), Math.atan2(z, Math.hypot(ux, w))];
    },
  };
}

export function gnomonic(p: Params): Raw {
  return spherical(p, 'perspective', 70, Math.tan, Math.atan);
}

export function orthographic(p: Params): Raw {
  return spherical(p, 'perspective', 90, Math.sin, r => (r > 1 + 1e-12 ? NaN : Math.asin(Math.min(1, r))));
}

/** Tilt-free view from a finite height, in radii above the surface (k0). */
export function nearSidePerspective(p: Params): Raw {
  const P = 1 + (p.k0 ?? 2), max = Math.acos(1 / P);
  return spherical(p, 'perspective', max * RAD - 0.01, c => ((P - 1) * Math.sin(c)) / (P - Math.cos(c)), r => {
    const q = (r * P) / Math.hypot(P - 1, r);
    return q > 1 + 1e-12 ? NaN : Math.asin(Math.min(1, q)) - Math.atan2(r, P - 1);
  });
}

/** Ellipsoidal azimuthal equidistant: true geodesic distances and azimuths from the centre. */
export function azimuthalEquidistant(p: Params): Raw {
  const e = p.ellipsoid ?? SPHERE, lat0 = p.lat0 ?? 0;
  const base = spherical(p, 'equidistant', 179.5, c => c, r => r);
  if (e.f === 0) return base;
  const g = new Geodesic(unit(e));
  return {
    property: 'equidistant', cut: { kind: 'cap', radius: 179 },
    fwd: (l, f): XY => {
      const r = g.inverse(lat0, 0, f * RAD, l * RAD), a = r.azi1 * DEG;
      return [r.s12 * Math.sin(a), r.s12 * Math.cos(a)];
    },
    inv: (x, y) => {
      const s = Math.hypot(x, y);
      if (s > Math.PI) return null;
      const q = g.direct(lat0, 0, Math.atan2(x, y) * RAD, s);
      return [q.lon2 * DEG, q.lat2 * DEG];
    },
  };
}

/** Lambert azimuthal equal-area, ellipsoidal (via authalic latitude, all aspects). */
export function lambertAzimuthal(p: Params): Raw {
  const e = p.ellipsoid ?? SPHERE, u = unit(e), p0 = (p.lat0 ?? 0) * DEG;
  const qp = authalicQ(u, 1), Rq = Math.sqrt(qp / 2);
  const beta = (f: number): number => Math.asin(Math.max(-1, Math.min(1, authalicQ(u, Math.sin(f)) / qp)));
  const b0 = beta(p0), s0 = Math.sin(b0), c0 = Math.cos(b0);
  const polar = Math.abs(p0) > H - 1e-10;
  const D = polar ? 1 : (u.nu(Math.sin(p0)) * Math.cos(p0)) / (Rq * c0);
  return {
    property: 'equal-area', cut: { kind: 'cap', radius: 179 },
    fwd: (l, f): XY => {
      const b = beta(f), s = Math.sin(b), c = Math.cos(b), d = 1 + s0 * s + c0 * c * Math.cos(l);
      if (d < 1e-12) return [NaN, NaN];
      const B = Rq * Math.sqrt(2 / d);
      return [B * D * c * Math.sin(l), (B / D) * (c0 * s - s0 * c * Math.cos(l))];
    },
    inv: (x, y) => {
      const xd = x / D, yd = y * D, r = Math.hypot(xd, yd);
      if (r > 2 * Rq) return null;
      if (r < 1e-300) return [0, p0];
      const ce = 2 * Math.asin(r / (2 * Rq)), sc = Math.sin(ce), cc = Math.cos(ce);
      const q = qp * (cc * s0 + (yd * sc * c0) / r);
      return [Math.atan2(xd * sc, r * c0 * cc - yd * s0 * sc), latitudeFromQ(u, q)];
    },
  };
}

/** Stereographic through the conformal sphere, ellipsoidal, all aspects. */
export function stereographic(p: Params): Raw {
  const e = p.ellipsoid ?? SPHERE, u = unit(e), p0 = (p.lat0 ?? 0) * DEG, k0 = p.k0 ?? 1;
  const chi = (f: number): number => (Math.abs(f) > H - 1e-12 ? f : Math.atan(taupf(Math.tan(f), e.es)));
  const x0 = chi(p0), s0 = Math.sin(x0), c0 = Math.cos(x0);
  // Radius that makes the scale k0 at the centre.
  const R = Math.abs(p0) > H - 1e-10
    ? 1 / ((1 - e.f) * Math.exp(e.es > 0 ? e.es * Math.atanh(e.es) : -e.es * Math.atan(e.es)))
    : (u.nu(Math.sin(p0)) * Math.cos(p0)) / c0;
  return {
    property: 'conformal', cut: { kind: 'cap', radius: 120 },
    fwd: (l, f): XY => {
      const x = chi(f), s = Math.sin(x), c = Math.cos(x), d = 1 + s0 * s + c0 * c * Math.cos(l);
      if (d < 1e-9) return [NaN, NaN];
      const A = (2 * R * k0) / d;
      return [A * c * Math.sin(l), A * (c0 * s - s0 * c * Math.cos(l))];
    },
    inv: (x, y) => {
      const r = Math.hypot(x, y);
      if (r === 0) return [0, p0];
      const ce = 2 * Math.atan(r / (2 * R * k0)), sc = Math.sin(ce), cc = Math.cos(ce);
      const sn = cc * s0 + (y * sc * c0) / r, w = c0 * cc - (y * s0 * sc) / r, v = (x * sc) / r;
      const h = Math.hypot(v, w);
      return [Math.atan2(v, w), h === 0 ? Math.sign(sn) * H : Math.atan(tauf(sn / h, e.es))];
    },
  };
}
