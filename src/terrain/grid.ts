import { Rng } from '../core/rng.js';

/** Elevations on a square lattice. Row 0 is the north edge; cells are `cell` metres apart. */
export interface Dem { readonly w: number; readonly h: number; readonly cell: number; readonly z: Float64Array }

export function makeDem(w: number, h: number, cell: number, f: (x: number, y: number) => number): Dem {
  const z = new Float64Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) z[y * w + x] = f(x, y);
  return { w, h, cell, z };
}

/** Bilinear sample at fractional grid coordinates, clamped to the edges. */
export function sample(d: Dem, x: number, y: number): number {
  const cx = Math.max(0, Math.min(d.w - 1, x)), cy = Math.max(0, Math.min(d.h - 1, y));
  const i = Math.min(d.w - 2, Math.floor(cx)), j = Math.min(d.h - 2, Math.floor(cy)), u = cx - i, v = cy - j, o = j * d.w + i;
  return (d.z[o]! * (1 - u) + d.z[o + 1]! * u) * (1 - v) + (d.z[o + d.w]! * (1 - u) + d.z[o + d.w + 1]! * u) * v;
}

/**
 * Droplet erosion (after Beyer 2015). Each drop follows the gradient with inertia, carries sediment up to a
 * capacity set by its speed, water and slope, and erodes over a small radius. Material leaves only with drops
 * that run off the sheet or evaporate while loaded.
 */
export function erode(d: Dem, seed: number, droplets: number): void {
  const { w, h, z } = d, r = new Rng(seed), k = 30 / d.cell;
  const R = 2, brush: [number, number, number][] = [];
  let sum = 0;
  for (let y = -R; y <= R; y++) for (let x = -R; x <= R; x++) {
    const q = Math.max(0, R + 0.5 - Math.hypot(x, y));
    if (q > 0) { brush.push([x, y, q]); sum += q; }
  }
  for (let n = 0; n < droplets; n++) {
    let x = r.range(R, w - 2 - R), y = r.range(R, h - 2 - R), dx = 0, dy = 0, speed = 1, water = 1, load = 0;
    for (let step = 0; step < 48; step++) {
      const i = Math.floor(x), j = Math.floor(y), u = x - i, v = y - j, o = j * w + i;
      const a = z[o]!, b = z[o + 1]!, c = z[o + w]!, e = z[o + w + 1]!;
      const gx = (b - a) * (1 - v) + (e - c) * v, gy = (c - a) * (1 - u) + (e - b) * u;
      dx = dx * 0.06 - gx * 0.94; dy = dy * 0.06 - gy * 0.94;
      const l = Math.hypot(dx, dy);
      if (l < 1e-9) break;
      dx /= l; dy /= l;
      const nx = x + dx, ny = y + dy, z0 = a * (1 - u) * (1 - v) + b * u * (1 - v) + c * (1 - u) * v + e * u * v;
      if (nx < R || ny < R || nx >= w - 1 - R || ny >= h - 1 - R) break;
      const dz = sample(d, nx, ny) - z0;
      const cap = Math.max(-dz * k, 0.05) * speed * water * 2.2;
      if (load > cap || dz > 0) {
        const drop = dz > 0 ? Math.min(dz, load) : (load - cap) * 0.25;
        load -= drop;
        z[o] = a + drop * (1 - u) * (1 - v); z[o + 1] = b + drop * u * (1 - v);
        z[o + w] = c + drop * (1 - u) * v; z[o + w + 1] = e + drop * u * v;
      } else {
        const take = Math.min((cap - load) * 0.25, -dz);
        for (const [bx, by, q] of brush) z[o + by * w + bx]! -= (take * q) / sum;
        load += take;
      }
      speed = Math.sqrt(Math.max(0.01, speed * speed - dz * k * 0.6));
      water *= 0.97;
      x = nx; y = ny;
    }
  }
}

/** Horn's gradient: rise per metre towards the east and towards the north. */
export function gradient(d: Dem, x: number, y: number): [number, number] {
  const at = (i: number, j: number): number => d.z[Math.max(0, Math.min(d.h - 1, j)) * d.w + Math.max(0, Math.min(d.w - 1, i))]!;
  // At the border the missing neighbour repeats, so the baseline shortens.
  const sx = x === 0 || x === d.w - 1 ? 4 : 8, sy = y === 0 || y === d.h - 1 ? 4 : 8;
  const e = at(x + 1, y - 1) + 2 * at(x + 1, y) + at(x + 1, y + 1) - at(x - 1, y - 1) - 2 * at(x - 1, y) - at(x - 1, y + 1);
  const n = at(x - 1, y - 1) + 2 * at(x, y - 1) + at(x + 1, y - 1) - at(x - 1, y + 1) - 2 * at(x, y + 1) - at(x + 1, y + 1);
  return [e / (sx * d.cell), n / (sy * d.cell)];
}

/** Slope in degrees and aspect (downhill bearing, degrees from north; NaN when flat). */
export function slopeAspect(d: Dem, x: number, y: number): { slope: number; aspect: number } {
  const [e, n] = gradient(d, x, y), m = Math.hypot(e, n);
  return { slope: Math.atan(m) * 180 / Math.PI, aspect: m === 0 ? NaN : (Math.atan2(-e, -n) * 180 / Math.PI + 360) % 360 };
}

/** Lambertian hillshade in [0, 1] for a sun at the given azimuth and altitude (degrees). */
export function hillshade(d: Dem, azimuth = 315, altitude = 45, exaggeration = 1): Float32Array {
  const out = new Float32Array(d.w * d.h), a = azimuth * Math.PI / 180, t = altitude * Math.PI / 180;
  const lx = Math.sin(a) * Math.cos(t), ly = Math.cos(a) * Math.cos(t), lz = Math.sin(t);
  for (let y = 0; y < d.h; y++) for (let x = 0; x < d.w; x++) {
    const [e, n] = gradient(d, x, y), gx = e * exaggeration, gy = n * exaggeration;
    out[y * d.w + x] = Math.max(0, (lz - gx * lx - gy * ly) / Math.sqrt(1 + gx * gx + gy * gy));
  }
  return out;
}
