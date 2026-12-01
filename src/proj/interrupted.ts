import { DEG } from '../core/math.js';
import { mollweide, sinusoidal } from './world.js';
import type { Lobe, Raw, XY } from './types.js';

const lobe = (west: number, east: number, lon0: number, north: boolean): Lobe =>
  ({ west, east, lon0, south: north ? 0 : -90, north: north ? 90 : 0 });

/** Goode's classic oceanic-interruption lobes. */
const GOODE: readonly Lobe[] = [
  lobe(-180, -40, -100, true), lobe(-40, 180, 30, true),
  lobe(-180, -100, -160, false), lobe(-100, -20, -60, false), lobe(-20, 80, 20, false), lobe(80, 180, 140, false),
];

/** Three equal gores per hemisphere, for the interrupted sinusoidal. */
const GORES: readonly Lobe[] = [-120, 0, 120].flatMap(c =>
  [lobe(c - 60, c + 60, c, true), lobe(c - 60, c + 60, c, false)]);

function interrupt(base: Raw, lobes: readonly Lobe[]): Raw {
  const find = (l: number, f: number): Lobe => {
    const ld = l / DEG;
    return lobes.find(b => (f >= 0) === b.north > 0 && ld >= b.west - 1e-9 && ld <= b.east + 1e-9)
      ?? lobes[0]!;
  };
  return {
    property: base.property, cut: { kind: 'lobes', lobes },
    fwd: (l, f): XY => {
      const c = find(l, f).lon0 * DEG, r = base.fwd(l - c, f);
      return [r[0] + c, r[1]];
    },
    inv: (x, y) => {
      for (const b of lobes) {
        if ((y >= 0) !== b.north > 0) continue;
        const r = base.inv(x - b.lon0 * DEG, y);
        if (!r) continue;
        const l = r[0] + b.lon0 * DEG;
        if (l >= b.west * DEG - 1e-9 && l <= b.east * DEG + 1e-9) return [l, r[1]];
      }
      return null;
    },
  };
}

/** Homolosine: sinusoidal towards the equator, Mollweide towards the poles, joined where their scales agree. */
function homolosine(): Raw {
  const s = sinusoidal(), m = mollweide(), phi = 40.73666 * DEG, off = m.fwd(0, phi)[1] - phi;
  return {
    property: 'equal-area', cut: { kind: 'rect', lat0: -90, lat1: 90 },
    fwd: (l, f): XY => {
      if (Math.abs(f) <= phi) return s.fwd(l, f);
      const r = m.fwd(l, f);
      return [r[0], r[1] - Math.sign(f) * off];
    },
    inv: (x, y) => (Math.abs(y) <= phi ? s.inv(x, y) : m.inv(x, y + Math.sign(y) * off)),
  };
}

export function goodeHomolosine(): Raw { return interrupt(homolosine(), GOODE); }
export function interruptedSinusoidal(): Raw { return interrupt(sinusoidal(), GORES); }
export function interruptedMollweide(): Raw { return interrupt(mollweide(), GOODE); }
