import { RAD } from '../core/math.js';
import { angle, toLonLat, toVector, pointInSphericalRing, type V3 } from './sphere.js';
import type { Pt } from './types.js';

/**
 * Hierarchical cells of exactly equal area. The sphere is unfolded onto a square through the
 * equal-area octahedral map, and the square is a Hilbert-ordered quadtree. An id is the Hilbert position
 * times 32 plus the level, so ids are plain integers below 2^53.
 */
export const MAX_LEVEL = 24;

/** Unit vector to the square [0, 1]^2. */
export function toSquare(v: V3): [number, number] {
  const x = Math.abs(v[0]), y = Math.abs(v[1]), z = Math.abs(v[2]);
  // 1 - |z| computed without cancellation near the poles.
  const r = Math.sqrt((x * x + y * y) / (1 + z));
  const phi = x === 0 && y === 0 ? 0 : Math.atan2(y, x) * (2 / Math.PI);
  let b = phi * r, a = r - b;
  if (v[2] < 0) { const t = a; a = 1 - b; b = 1 - t; }
  return [(1 + (v[0] < 0 ? -a : a)) / 2, (1 + (v[1] < 0 ? -b : b)) / 2];
}

export function fromSquare(s: number, t: number): V3 {
  const u = 2 * s - 1, v = 2 * t - 1, au = Math.abs(u), av = Math.abs(v), d = 1 - au - av;
  const r = 1 - Math.abs(d), phi = r === 0 ? 0 : (((av - au) / r + 1) * Math.PI) / 4;
  const k = r * Math.sqrt(Math.max(0, 2 - r * r)), z = (d < 0 ? -1 : 1) * (1 - r * r);
  return [(u < 0 ? -1 : 1) * k * Math.cos(phi), (v < 0 ? -1 : 1) * k * Math.sin(phi), z];
}

function hilbertPos(level: number, i: number, j: number): number {
  let d = 0;
  for (let l = level - 1; l >= 0; l--) {
    const s = 2 ** l, rx = Math.floor(i / s) & 1, ry = Math.floor(j / s) & 1;
    d = d * 4 + ((3 * rx) ^ ry);
    if (ry === 0) {
      if (rx === 1) { i = s * 2 - 1 - (i % (s * 2)); j = s * 2 - 1 - (j % (s * 2)); }
      const t = i; i = j; j = t;
    }
  }
  return d;
}

function hilbertIJ(level: number, d: number): [number, number] {
  let i = 0, j = 0;
  for (let l = 0; l < level; l++) {
    const q = Math.floor(d / 4 ** l) % 4, s = 2 ** l, rx = q >> 1, ry = (q & 1) ^ rx;
    if (ry === 0) {
      if (rx === 1) { i = s - 1 - i; j = s - 1 - j; }
      const t = i; i = j; j = t;
    }
    i += s * rx; j += s * ry;
  }
  return [i, j];
}

export const cellLevel = (id: number): number => id % 32;

function parts(id: number): { level: number; i: number; j: number } {
  const level = id % 32, pos = Math.floor(id / 32);
  if (!Number.isInteger(id) || level > MAX_LEVEL || pos < 0 || pos >= 4 ** level) throw new RangeError('not a cell id');
  const [i, j] = hilbertIJ(level, pos);
  return { level, i, j };
}

const make = (level: number, i: number, j: number): number => hilbertPos(level, i, j) * 32 + level;

export function cellAt(lon: number, lat: number, level: number): number {
  if (!(Number.isInteger(level) && level >= 0 && level <= MAX_LEVEL)) throw new RangeError('level must be 0 to 24');
  const [s, t] = toSquare(toVector(lon, lat)), n = 2 ** level;
  return make(level, Math.min(n - 1, Math.floor(s * n)), Math.min(n - 1, Math.floor(t * n)));
}

export function cellCentre(id: number): [number, number] {
  const { level, i, j } = parts(id), n = 2 ** level;
  return toLonLat(fromSquare((i + 0.5) / n, (j + 0.5) / n));
}

export function cellParent(id: number): number {
  const level = id % 32;
  if (level === 0) throw new RangeError('the root has no parent');
  return Math.floor(Math.floor(id / 32) / 4) * 32 + level - 1;
}

export function cellChildren(id: number): [number, number, number, number] {
  const level = id % 32, p = Math.floor(id / 32) * 4;
  if (level >= MAX_LEVEL) throw new RangeError('cells stop at level 24');
  return [0, 1, 2, 3].map(k => (p + k) * 32 + level + 1) as [number, number, number, number];
}

/** Four edge neighbours; the square's border folds onto itself, which closes the sphere. */
export function cellNeighbours(id: number): number[] {
  const { level, i, j } = parts(id), n = 2 ** level;
  return ([[i + 1, j], [i - 1, j], [i, j + 1], [i, j - 1]] as const).map(([a, b]) => {
    if (a < 0 || a >= n) return make(level, a < 0 ? 0 : n - 1, n - 1 - b);
    if (b < 0 || b >= n) return make(level, n - 1 - a, b < 0 ? 0 : n - 1);
    return make(level, a, b);
  });
}

/** Cell outline with `k` points per side, as [lon, lat], counter-clockwise seen from outside. */
export function cellBoundary(id: number, k = 8): [number, number][] {
  const { level, i, j } = parts(id), n = 2 ** level, out: [number, number][] = [];
  const sides: readonly [number, number, number, number][] = [[0, 0, 1, 0], [1, 0, 0, 1], [1, 1, -1, 0], [0, 1, 0, -1]];
  for (const [x, y, dx, dy] of sides) {
    for (let m = 0; m < k; m++) out.push(toLonLat(fromSquare((i + x + (dx * m) / k) / n, (j + y + (dy * m) / k) / n)));
  }
  return out;
}

/** Centre and a radius (radians) that certainly covers the cell. */
function bound(id: number): { c: V3; r: number } {
  const c = toVector(...cellCentre(id));
  let r = 0;
  for (const [lon, lat] of cellBoundary(id, 8)) r = Math.max(r, angle(c, toVector(lon, lat)));
  return { c, r: Math.min(Math.PI, r * 1.12) };
}

/** Distance in radians from a point to a minor arc. */
function arcDistance(p: V3, a: V3, b: V3): number {
  const n: V3 = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const l = Math.hypot(...n);
  if (l > 1e-15) {
    const s = (p[0] * n[0] + p[1] * n[1] + p[2] * n[2]) / l;
    const q: V3 = [p[0] - (s * n[0]) / l, p[1] - (s * n[1]) / l, p[2] - (s * n[2]) / l];
    const u = (a[1] * q[2] - a[2] * q[1]) * n[0] + (a[2] * q[0] - a[0] * q[2]) * n[1] + (a[0] * q[1] - a[1] * q[0]) * n[2];
    const w = (q[1] * b[2] - q[2] * b[1]) * n[0] + (q[2] * b[0] - q[0] * b[2]) * n[1] + (q[0] * b[1] - q[1] * b[0]) * n[2];
    if (u >= 0 && w >= 0) return Math.abs(Math.asin(Math.max(-1, Math.min(1, s))));
  }
  return Math.min(angle(p, a), angle(p, b));
}

/** Cells no finer than `level` that together cover the region; full cells are kept whole. */
function cover(level: number, test: (c: V3, r: number, lon: number, lat: number) => 'out' | 'in' | 'mixed'): number[] {
  const out: number[] = [], st = [0];
  while (st.length) {
    const id = st.pop()!, b = bound(id), [lon, lat] = cellCentre(id);
    const r = test(b.c, b.r, lon, lat);
    if (r === 'out') continue;
    if (r === 'in' || cellLevel(id) >= level) out.push(id); else st.push(...cellChildren(id));
  }
  return out.sort((a, b) => a / 4 ** cellLevel(a) - b / 4 ** cellLevel(b));
}

export function coverCap(lon: number, lat: number, radiusDeg: number, level: number): number[] {
  const p = toVector(lon, lat), R = radiusDeg / RAD;
  return cover(level, (c, r) => {
    const d = angle(p, c);
    return d > R + r ? 'out' : d + r <= R ? 'in' : 'mixed';
  });
}

export function coverPolygon(ring: readonly Pt[], level: number): number[] {
  const vs = ring.map(p => toVector(p[0], p[1]));
  return cover(level, (c, r, lon, lat) => {
    if (vs.some((v, i) => arcDistance(c, v, vs[(i + 1) % vs.length]!) <= r)) return 'mixed';
    return pointInSphericalRing(ring, lon, lat) ? 'in' : 'out';
  });
}
