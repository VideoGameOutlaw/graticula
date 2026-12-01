import { fbm } from '../core/rng.js';
import { erode, makeDem, type Dem } from './grid.js';
import { drainage } from './hydrology.js';

/**
 * Synthetic mountains: warped ridged noise on a tilted base. A first round of rain shapes the valleys, closed basins are
 * then filled and roughened so that water finds its way out, and a second round cuts through the fills.
 */
export function syntheticDem(seed: number, size: number, cell = 30, droplets = size * size): Dem {
  const s = 3.2 / size;
  const d = makeDem(size, size, cell, (x, y) => {
    const u = x * s, v = y * s, wx = u + 0.5 * fbm(u + 9, v, seed + 7, 4), wy = v + 0.5 * fbm(u, v + 9, seed + 8, 4);
    const ridge = 1 - Math.abs(fbm(wx, wy, seed, 6)) * 2.6, broad = fbm(u * 0.5, v * 0.5, seed + 3, 3);
    return 420 + 520 * broad + 360 * ridge * ridge * Math.sign(ridge) * (0.6 + broad) + (size / 2 - y) * (520 / size);
  });
  erode(d, seed + 99, Math.round(droplets / 2));
  for (let pass = 0; pass < 2; pass++) {
    const f = drainage(d).filled;
    for (let i = 0; i < d.z.length; i++) {
      const deep = f[i]! - d.z[i]!;
      if (deep > 0) d.z[i] = f[i]! + Math.min(1, deep) * 9 * fbm((i % size) / 9, Math.floor(i / size) / 9, seed + 40 + pass, 4);
    }
    erode(d, seed + 100 + pass, Math.round(droplets / 4));
  }
  return d;
}
