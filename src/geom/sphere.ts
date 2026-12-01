import { DEG, RAD, wrapDeg } from '../core/math.js';
import type { Pt } from './types.js';

export type V3 = readonly [number, number, number];

export function toVector(lon: number, lat: number): V3 {
  const l = lon * DEG, p = lat * DEG, c = Math.cos(p);
  return [c * Math.cos(l), c * Math.sin(l), Math.sin(p)];
}

export function toLonLat(v: V3): [number, number] {
  return [Math.atan2(v[1], v[0]) * RAD, Math.atan2(v[2], Math.hypot(v[0], v[1])) * RAD];
}

export const dot3 = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross3 = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/** Angle between unit vectors, accurate at every separation. */
export function angle(a: V3, b: V3): number {
  const c = cross3(a, b);
  return Math.atan2(Math.hypot(c[0], c[1], c[2]), dot3(a, b));
}

/** Three-axis rotation that brings (lon, lat) to the map centre, then turns by gamma. Degrees. */
export class Rotation {
  private readonly m: number[];
  constructor(readonly lon: number, readonly lat: number, readonly gamma = 0) {
    const [sl, cl] = [Math.sin(lon * DEG), Math.cos(lon * DEG)], [sp, cp] = [Math.sin(lat * DEG), Math.cos(lat * DEG)];
    const [sg, cg] = [Math.sin(gamma * DEG), Math.cos(gamma * DEG)];
    const r0 = [cp * cl, cp * sl, sp], e = [-sl, cl, 0], n = [-sp * cl, -sp * sl, cp];
    this.m = [...r0, ...e.map((v, i) => cg * v + sg * n[i]!), ...n.map((v, i) => cg * v - sg * e[i]!)];
  }

  apply(lon: number, lat: number): [number, number] { return this.turn(toVector(lon, lat)); }

  /** Rotated position of a unit vector, in degrees. */
  turn(v: V3): [number, number] {
    const m = this.m;
    return toLonLat([m[0]! * v[0] + m[1]! * v[1] + m[2]! * v[2], m[3]! * v[0] + m[4]! * v[1] + m[5]! * v[2],
      m[6]! * v[0] + m[7]! * v[1] + m[8]! * v[2]]);
  }

  invert(lon: number, lat: number): [number, number] {
    const v = toVector(lon, lat), m = this.m;
    return toLonLat([m[0]! * v[0] + m[3]! * v[1] + m[6]! * v[2], m[1]! * v[0] + m[4]! * v[1] + m[7]! * v[2],
      m[2]! * v[0] + m[5]! * v[1] + m[8]! * v[2]]);
  }
}

/** Signed spherical area (steradians, interior on the left) and the net longitude winding in turns. */
export function ringExcess(ring: readonly Pt[]): { excess: number; turns: number } {
  let e = 0, w = 0;
  for (let i = 0; i < ring.length; i++) {
    const [l1, p1] = ring[i]!, [l2, p2] = ring[(i + 1) % ring.length]!;
    const d = wrapDeg(l2 - l1), t1 = Math.tan((p1 * DEG) / 2), t2 = Math.tan((p2 * DEG) / 2);
    e -= 2 * Math.atan2(Math.tan((d * DEG) / 2) * (t1 + t2), 1 + t1 * t2);
    w += d;
  }
  return { excess: e, turns: Math.round(w / 360) };
}

/** Area in steradians, in [0, 4 pi), of the region to the left of the ring. Great-circle edges. */
export function sphericalArea(ring: readonly Pt[]): number {
  const { excess, turns } = ringExcess(ring);
  const a = excess + 2 * Math.PI * Math.abs(turns);
  return ((a % (4 * Math.PI)) + 4 * Math.PI) % (4 * Math.PI);
}

/** Does the region to the left of the ring contain the north pole? */
function holdsNorthPole(ring: readonly Pt[]): boolean {
  const { excess, turns } = ringExcess(ring);
  return turns !== 0 ? turns > 0 : excess < 0;
}

/** Point in spherical polygon (region to the left of the ring), by crossings of the meridian to the north pole. */
export function pointInSphericalRing(ring: readonly Pt[], lon: number, lat: number): boolean {
  let inside = holdsNorthPole(ring);
  for (let i = 0; i < ring.length; i++) {
    const [l1, p1] = ring[i]!, [l2, p2] = ring[(i + 1) % ring.length]!;
    const a = wrapDeg(l1 - lon), b = wrapDeg(l2 - lon), d = wrapDeg(l2 - l1);
    // The edge meets the meridian when its ends lie on opposite sides and it goes the short way.
    if (a >= 0 === b >= 0 || Math.abs(d) >= 180 || Math.abs(a - b) > 180) continue;
    const s = Math.sin(d * DEG);
    const t = (Math.tan(p1 * DEG) * Math.sin(b * DEG) - Math.tan(p2 * DEG) * Math.sin(a * DEG)) / s;
    if (Math.atan(t) * RAD > lat) inside = !inside;
  }
  return inside;
}

/** Point a fraction t along the minor great-circle arc. */
export function interpolate(a: Pt, b: Pt, t: number): [number, number] {
  const u = toVector(a[0], a[1]), v = toVector(b[0], b[1]), w = angle(u, v), s = Math.sin(w);
  if (s < 1e-12) return [a[0], a[1]];
  const p = Math.sin((1 - t) * w) / s, q = Math.sin(t * w) / s;
  return toLonLat([p * u[0] + q * v[0], p * u[1] + q * v[1], p * u[2] + q * v[2]]);
}

/** Insert great-circle points so that no edge exceeds `step` degrees. */
export function densify(line: readonly Pt[], step: number, closed: boolean): [number, number][] {
  const out: [number, number][] = [], n = line.length;
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const a = line[i]!, b = line[(i + 1) % n]!;
    out.push([a[0], a[1]]);
    const k = Math.ceil((angle(toVector(a[0], a[1]), toVector(b[0], b[1])) * RAD) / step);
    for (let j = 1; j < k; j++) out.push(interpolate(a, b, j / k));
  }
  if (!closed && n) out.push([line[n - 1]![0], line[n - 1]![1]]);
  return out;
}
