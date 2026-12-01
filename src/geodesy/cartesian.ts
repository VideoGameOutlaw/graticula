import { DEG, RAD } from '../core/math.js';
import { Ellipsoid, WGS84 } from './ellipsoid.js';

export type Vec3 = readonly [number, number, number];

/** Geodetic (degrees, metres) to earth-centred earth-fixed. */
export function toGeocentric(lat: number, lon: number, h: number, e: Ellipsoid = WGS84): [number, number, number] {
  const p = lat * DEG, l = lon * DEG;
  const s = Math.sin(p), c = Math.abs(lat) === 90 ? 0 : Math.cos(p), n = e.nu(s);
  return [(n + h) * c * Math.cos(l), (n + h) * c * Math.sin(l), (n * (1 - e.e2) + h) * s];
}

/**
 * Earth-centred to geodetic. Bowring's starting value followed by Newton iteration on the reduced
 * latitude, which converges for all points outside the evolute of the meridian ellipse.
 */
export function fromGeocentric(x: number, y: number, z: number, e: Ellipsoid = WGS84): {
  lat: number; lon: number; h: number;
} {
  const p = Math.hypot(x, y);
  const lon = p === 0 ? 0 : Math.atan2(y, x) * RAD;
  if (p === 0 && z === 0) return { lat: 90, lon, h: -e.b };
  const c = e.a * e.e2;
  let u = Math.atan2(e.a * z, e.b * p);
  for (let i = 0; i < 12; i++) {
    const s = Math.sin(u), k = Math.cos(u);
    // Distance condition: derivative of the squared distance to the meridian ellipse.
    const g = e.a * p * s - e.b * z * k - c * e.a * s * k;
    const dg = e.a * p * k + e.b * z * s - c * e.a * (k * k - s * s);
    const d = g / dg;
    u -= d;
    if (Math.abs(d) < 1e-16) break;
  }
  const su = Math.sin(u), cu = Math.cos(u);
  const phi = Math.atan2(e.a * su, e.b * cu);
  const dr = p - e.a * cu, dz = z - e.b * su;
  const h = dr * Math.cos(phi) + dz * Math.sin(phi);
  return { lat: phi * RAD, lon, h };
}

/** Local east-north-up frame about a geodetic origin. */
export class Topocentric {
  private readonly o: [number, number, number];
  private readonly r: readonly [Vec3, Vec3, Vec3];

  constructor(lat: number, lon: number, h: number, private readonly e: Ellipsoid = WGS84) {
    this.o = toGeocentric(lat, lon, h, e);
    const sp = Math.sin(lat * DEG), cp = Math.cos(lat * DEG), sl = Math.sin(lon * DEG), cl = Math.cos(lon * DEG);
    this.r = [[-sl, cl, 0], [-sp * cl, -sp * sl, cp], [cp * cl, cp * sl, sp]];
  }

  forward(lat: number, lon: number, h: number): [number, number, number] {
    const g = toGeocentric(lat, lon, h, this.e);
    const d: Vec3 = [g[0] - this.o[0], g[1] - this.o[1], g[2] - this.o[2]];
    return this.r.map(v => v[0] * d[0] + v[1] * d[1] + v[2] * d[2]) as [number, number, number];
  }

  inverse(east: number, north: number, up: number): { lat: number; lon: number; h: number } {
    const c = [0, 1, 2].map(i => this.o[i]! + this.r[0][i]! * east + this.r[1][i]! * north + this.r[2][i]! * up);
    return fromGeocentric(c[0]!, c[1]!, c[2]!, this.e);
  }
}

/** Seven-parameter similarity (position-vector convention): metres, arc-seconds, parts per million. */
export interface Helmert { tx: number; ty: number; tz: number; rx: number; ry: number; rz: number; ppm: number }

function rotation(h: Helmert): [Vec3, Vec3, Vec3] {
  const k = DEG / 3600;
  const [a, b, c] = [h.rx * k, h.ry * k, h.rz * k];
  const [sa, ca, sb, cb, sc, cc] = [Math.sin(a), Math.cos(a), Math.sin(b), Math.cos(b), Math.sin(c), Math.cos(c)];
  return [
    [cb * cc, sa * sb * cc - ca * sc, ca * sb * cc + sa * sc],
    [cb * sc, sa * sb * sc + ca * cc, ca * sb * sc - sa * cc],
    [-sb, sa * cb, ca * cb],
  ];
}

export function helmertForward(h: Helmert, v: Vec3): [number, number, number] {
  const r = rotation(h), m = 1 + h.ppm * 1e-6;
  const t = [h.tx, h.ty, h.tz];
  return r.map((row, i) => t[i]! + m * (row[0] * v[0] + row[1] * v[1] + row[2] * v[2])) as [number, number, number];
}

/** Exact inverse of helmertForward (the rotation is a true rotation, not the small-angle matrix). */
export function helmertInverse(h: Helmert, v: Vec3): [number, number, number] {
  const r = rotation(h), m = 1 + h.ppm * 1e-6;
  const d = [(v[0] - h.tx) / m, (v[1] - h.ty) / m, (v[2] - h.tz) / m];
  return [0, 1, 2].map(i => r[0][i]! * d[0]! + r[1][i]! * d[1]! + r[2][i]! * d[2]!) as [number, number, number];
}

/** Move a geodetic position from one datum to another through geocentric space. */
export function datumShift(lat: number, lon: number, h: number, from: Ellipsoid, to: Ellipsoid, t: Helmert): {
  lat: number; lon: number; h: number;
} {
  return fromGeocentric(...helmertForward(t, toGeocentric(lat, lon, h, from)), to);
}
