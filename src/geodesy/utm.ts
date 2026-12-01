import { normLon } from '../core/math.js';
import { PolarStereographic } from '../proj/polar.js';
import { TransverseMercator } from '../proj/tmerc.js';
import { WGS84 } from './ellipsoid.js';

const tm = new TransverseMercator(WGS84, 0.9996);
const ups = new PolarStereographic(WGS84, 0.994);

export interface GridPoint {
  /** 1-60 for UTM, 0 for the polar (UPS) grid. */
  zone: number;
  north: boolean;
  x: number;
  y: number;
  /** Grid convergence in degrees and point scale factor. */
  gamma: number;
  k: number;
}

/** Standard zone including the Norway and Svalbard exceptions; 0 in the polar caps. */
export function standardZone(lat: number, lon: number): number {
  if (lat >= 84 || lat < -80) return 0;
  const l = normLon(lon);
  let z = Math.floor((l + 180) / 6) + 1;
  if (lat >= 56 && lat < 64 && l >= 3 && l < 12) z = 32;
  if (lat >= 72 && l >= 0 && l < 42) z = 2 * Math.floor((l + 183) / 12) + 1;
  return z;
}

export function centralMeridian(zone: number): number { return zone * 6 - 183; }

export function toUtmUps(lat: number, lon: number, zone = standardZone(lat, lon)): GridPoint {
  const north = lat >= 0;
  if (zone === 0) {
    const r = ups.forward(north, lat, lon);
    return { zone, north, x: r.x + 2e6, y: r.y + 2e6, gamma: r.gamma, k: r.k };
  }
  if (!(zone >= 1 && zone <= 60)) throw new RangeError('UTM zone must be 1 to 60');
  const r = tm.forward(centralMeridian(zone), lat, lon);
  return { zone, north, x: r.x + 5e5, y: r.y + (north ? 0 : 1e7), gamma: r.gamma, k: r.k };
}

export function fromUtmUps(zone: number, north: boolean, x: number, y: number): {
  lat: number; lon: number; gamma: number; k: number;
} {
  if (zone === 0) return ups.reverse(north, x - 2e6, y - 2e6);
  if (!(zone >= 1 && zone <= 60)) throw new RangeError('UTM zone must be 1 to 60');
  return tm.reverse(centralMeridian(zone), x - 5e5, y - (north ? 0 : 1e7));
}

const BANDS = 'CDEFGHJKLMNPQRSTUVWX';
const COLS = ['ABCDEFGH', 'JKLMNPQR', 'STUVWXYZ'];
const ROWS = 'ABCDEFGHJKLMNPQRSTUV';
const UPS_COL_W = 'JKLPQRSTUXYZ', UPS_COL_E = 'ABCFGHJKLPQR';
const UPS_ROW_N = 'ABCDEFGHJKLMNP', UPS_ROW_S = 'ABCDEFGHJKLMNPQRSTUVWXYZ';

export function latitudeBand(lat: number): string {
  return BANDS[Math.max(0, Math.min(19, Math.floor(lat / 8) + 10))]!;
}

/** MGRS reference; digits 0 (100 km) to 5 (1 m) per axis. Coordinates are truncated, not rounded. */
export function toMgrs(lat: number, lon: number, digits = 5): string {
  if (!(Number.isInteger(digits) && digits >= 0 && digits <= 5)) throw new RangeError('digits must be 0 to 5');
  const g = toUtmUps(lat, lon);
  const ix = Math.floor(g.x / 1e5), iy = Math.floor(g.y / 1e5);
  const part = (v: number): string =>
    digits === 0 ? '' : String(Math.floor((v - Math.floor(v / 1e5) * 1e5) / 10 ** (5 - digits))).padStart(digits, '0');
  const tail = part(g.x) + part(g.y);
  if (g.zone === 0) {
    const west = g.x < 2e6;
    const band = g.north ? (west ? 'Y' : 'Z') : west ? 'A' : 'B';
    const rowStart = g.north ? 13 : 8;
    const col = west ? UPS_COL_W[ix - 8] : UPS_COL_E[ix - 20];
    const row = (g.north ? UPS_ROW_N : UPS_ROW_S)[iy - rowStart];
    if (!col || !row) throw new RangeError('outside the UPS grid');
    return band + col + row + tail;
  }
  const col = COLS[(g.zone - 1) % 3]![ix - 1];
  const row = ROWS[(iy + (g.zone % 2 === 0 ? 5 : 0)) % 20]!;
  if (!col) throw new RangeError('outside the UTM grid');
  return `${String(g.zone).padStart(2, '0')}${latitudeBand(lat)}${col}${row}${tail}`;
}

/** Centre of the MGRS square named by the reference. */
export function fromMgrs(ref: string): { lat: number; lon: number; precision: number } {
  const s = ref.replace(/\s+/g, '').toUpperCase();
  const m = /^(\d{1,2})?([A-Z])([A-Z])([A-Z])(\d*)$/.exec(s);
  if (!m) throw new SyntaxError(`not an MGRS reference: ${ref}`);
  const [, z, band, colL, rowL, dig] = m as unknown as [string, string | undefined, string, string, string, string];
  if (dig.length % 2 || dig.length > 10) throw new SyntaxError('MGRS digits must come in equal pairs');
  const nd = dig.length / 2, prec = 10 ** (5 - nd);
  const dx = (nd ? Number(dig.slice(0, nd)) : 0) * prec + prec / 2;
  const dy = (nd ? Number(dig.slice(nd)) : 0) * prec + prec / 2;
  if (!z) {
    const k = 'ABYZ'.indexOf(band);
    if (k < 0) throw new SyntaxError('polar references start with A, B, Y or Z');
    const north = k >= 2, west = k % 2 === 0;
    const ci = (west ? UPS_COL_W : UPS_COL_E).indexOf(colL);
    const ri = (north ? UPS_ROW_N : UPS_ROW_S).indexOf(rowL);
    if (ci < 0 || ri < 0) throw new SyntaxError('invalid polar square letters');
    const p = fromUtmUps(0, north, (ci + (west ? 8 : 20)) * 1e5 + dx, (ri + (north ? 13 : 8)) * 1e5 + dy);
    return { lat: p.lat, lon: p.lon, precision: prec };
  }
  const zone = Number(z), bi = BANDS.indexOf(band);
  if (zone < 1 || zone > 60 || bi < 0) throw new SyntaxError('invalid grid zone designator');
  const ci = COLS[(zone - 1) % 3]!.indexOf(colL), ri0 = ROWS.indexOf(rowL);
  if (ci < 0 || ri0 < 0) throw new SyntaxError('invalid 100 km square letters');
  const x = (ci + 1) * 1e5 + dx;
  const ri = (ri0 - (zone % 2 === 0 ? 5 : 0) + 20) % 20;
  const north = bi >= 10;
  // The row letter repeats every 2000 km. Choose the cycle that lands in (or beside) the latitude band.
  const south = (bi - 10) * 8, northEdge = bi === 19 ? 84 : south + 8;
  let best: { lat: number; lon: number } | null = null, bestErr = Infinity;
  for (let cyc = 0; cyc < 6; cyc++) {
    const y = (ri + cyc * 20) * 1e5 + dy;
    if (y > 1e7 + 1e5) break;
    const p = fromUtmUps(zone, north, x, y);
    const err = p.lat < south ? south - p.lat : p.lat > northEdge ? p.lat - northEdge : 0;
    if (err < bestErr) { bestErr = err; best = p; }
  }
  if (!best || bestErr > 1.5) throw new SyntaxError('square does not exist in this latitude band');
  return { lat: best.lat, lon: best.lon, precision: prec };
}
