import { DEG, tauf, taupf } from '../core/math.js';
import { authalicQ, latitudeFromQ, meridianDistance, latitudeFromMeridian } from '../geodesy/auxlat.js';
import { Ellipsoid, SPHERE } from '../geodesy/ellipsoid.js';
import { TransverseMercator } from './tmerc.js';
import type { Cut, Params, Raw, XY } from './types.js';

const H = Math.PI / 2;
const world: Cut = { kind: 'rect', lat0: -90, lat1: 90 };
const unit = (e: Ellipsoid): Ellipsoid => new Ellipsoid(1, e.f);

export function equirectangular(p: Params): Raw {
  const e = p.ellipsoid ?? SPHERE, u = unit(e), s = (p.lat1 ?? 0) * DEG, c = u.nu(Math.sin(s)) * Math.cos(s);
  return {
    property: 'equidistant', cut: world,
    fwd: (l, f) => [c * l, meridianDistance(u, f)],
    inv: (x, y) => {
      const f = latitudeFromMeridian(u, y);
      return Math.abs(f) > H + 1e-9 ? null : [x / c, f];
    },
  };
}

export function mercator(p: Params): Raw {
  const e = p.ellipsoid ?? SPHERE, k0 = p.k0 ?? 1;
  return {
    property: 'conformal', cut: { kind: 'rect', lat0: -85.05, lat1: 85.05 },
    fwd: (l, f) => [k0 * l, k0 * Math.asinh(taupf(Math.tan(f), e.es))],
    inv: (x, y) => [x / k0, Math.atan(tauf(Math.sinh(y / k0), e.es))],
  };
}

export function cylindricalEqualArea(p: Params): Raw {
  const e = p.ellipsoid ?? SPHERE, u = unit(e), s = (p.lat1 ?? 0) * DEG;
  const k0 = u.nu(Math.sin(s)) * Math.cos(s), qp = authalicQ(u, 1);
  return {
    property: 'equal-area', cut: world,
    fwd: (l, f) => [k0 * l, authalicQ(u, Math.sin(f)) / (2 * k0)],
    inv: (x, y) => Math.abs(2 * y * k0) > qp * (1 + 1e-12) ? null : [x / k0, latitudeFromQ(u, 2 * y * k0)],
  };
}

export function miller(): Raw {
  return {
    property: 'compromise', cut: world,
    fwd: (l, f) => [l, 1.25 * Math.log(Math.tan(Math.PI / 4 + 0.4 * f))],
    inv: (x, y) => [x, 2.5 * (Math.atan(Math.exp(0.8 * y)) - Math.PI / 4)],
  };
}

export function gallStereographic(): Raw {
  const c = Math.SQRT1_2, d = 1 + Math.SQRT1_2;
  return {
    property: 'compromise', cut: world,
    fwd: (l, f) => [c * l, d * Math.tan(f / 2)],
    inv: (x, y) => [x / c, 2 * Math.atan(y / d)],
  };
}

export function transverseMercator(p: Params): Raw {
  const t = new TransverseMercator(unit(p.ellipsoid ?? SPHERE), p.k0 ?? 1);
  return {
    property: 'conformal', cut: { kind: 'rect', lat0: -90, lat1: 90, lon: 80 },
    fwd: (l, f): XY => {
      // Near 90 degrees from the meridian the ellipsoidal map has a branch cut that the series cannot follow.
      if (Math.abs(l) > 85 * DEG) return [NaN, NaN];
      const r = t.forward(0, f / DEG, l / DEG);
      return [r.x, r.y];
    },
    inv: (x, y) => {
      const r = t.reverse(0, x, y);
      return [r.lon * DEG, r.lat * DEG];
    },
  };
}

/** Mercator about an oblique great circle through (0, lat0) with azimuth lat1 (degrees), on the sphere. */
export function obliqueMercator(p: Params): Raw {
  const f0 = (p.lat0 ?? 40) * DEG, az = (p.lat1 ?? 45) * DEG;
  const ux = [Math.cos(f0), 0, Math.sin(f0)] as const;
  const ut = [-Math.cos(az) * Math.sin(f0), Math.sin(az), Math.cos(az) * Math.cos(f0)] as const;
  const un = [ux[1] * ut[2] - ux[2] * ut[1], ux[2] * ut[0] - ux[0] * ut[2], ux[0] * ut[1] - ux[1] * ut[0]] as const;
  return {
    property: 'conformal', cut: { kind: 'rect', lat0: -90, lat1: 90 },
    fwd: (l, f): XY => {
      const v = [Math.cos(f) * Math.cos(l), Math.cos(f) * Math.sin(l), Math.sin(f)];
      const a = v[0]! * ux[0] + v[1]! * ux[1] + v[2]! * ux[2], b = v[0]! * ut[0] + v[1]! * ut[1] + v[2]! * ut[2];
      const c = v[0]! * un[0] + v[1]! * un[1] + v[2]! * un[2];
      if (Math.abs(c) > 1 - 1e-15) return [NaN, NaN];
      return [Math.atan2(b, a), Math.atanh(c)];
    },
    inv: (x, y) => {
      const c = Math.tanh(y), q = 1 / Math.cosh(y), a = q * Math.cos(x), b = q * Math.sin(x);
      const v = [0, 1, 2].map(i => a * ux[i]! + b * ut[i]! + c * un[i]!);
      return [Math.atan2(v[1]!, v[0]!), Math.atan2(v[2]!, Math.hypot(v[0]!, v[1]!))];
    },
  };
}
