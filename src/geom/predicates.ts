/** Exact geometric predicates: a floating-point filter first, exact rational arithmetic when it cannot decide. */

const EPS = 2 ** -53;
const CCW_BOUND = (3 + 16 * EPS) * EPS;
const INCIRCLE_BOUND = (10 + 96 * EPS) * EPS;

const f64 = new Float64Array(1);
const u64 = new BigUint64Array(f64.buffer);

/** Exact integer value of v * 2^1074. */
function big(v: number): bigint {
  f64[0] = v;
  const bits = u64[0]!, neg = bits >> 63n, exp = Number((bits >> 52n) & 0x7ffn), frac = bits & 0xfffffffffffffn;
  if (exp === 0x7ff) throw new RangeError('coordinates must be finite');
  const m = exp === 0 ? frac : (frac | 0x10000000000000n) << BigInt(exp - 1);
  return neg ? -m : m;
}

const sgn = (x: bigint): number => (x > 0n ? 1 : x < 0n ? -1 : 0);

/** Counts of exact fallbacks, for tests and benchmarks. */
export const exactCalls = { orient: 0, incircle: 0 };

/** Sign of the signed area of abc: +1 counter-clockwise, -1 clockwise, 0 exactly collinear. */
export function orient(ax: number, ay: number, bx: number, by: number, cx: number, cy: number): number {
  const l = (ax - cx) * (by - cy), r = (ay - cy) * (bx - cx), det = l - r;
  const bound = CCW_BOUND * (Math.abs(l) + Math.abs(r));
  // A product that underflowed to zero proves nothing, so a zero bound goes to the exact path.
  if (det > bound + 1e-300 || -det > bound + 1e-300) return det > 0 ? 1 : -1;
  if ((ax === cx && bx === cx) || (ay === cy && by === cy)) return 0;
  exactCalls.orient++;
  const CX = big(cx), CY = big(cy);
  return sgn((big(ax) - CX) * (big(by) - CY) - (big(ay) - CY) * (big(bx) - CX));
}

/** +1 when d lies inside the circle through the counter-clockwise triangle abc, -1 outside, 0 on it. */
export function incircle(ax: number, ay: number, bx: number, by: number, cx: number, cy: number,
  dx: number, dy: number): number {
  const adx = ax - dx, ady = ay - dy, bdx = bx - dx, bdy = by - dy, cdx = cx - dx, cdy = cy - dy;
  const bc = bdx * cdy, cb = cdx * bdy, ca = cdx * ady, ac = adx * cdy, ab = adx * bdy, ba = bdx * ady;
  const al = adx * adx + ady * ady, bl = bdx * bdx + bdy * bdy, cl = cdx * cdx + cdy * cdy;
  const det = al * (bc - cb) + bl * (ca - ac) + cl * (ab - ba);
  const perm = (Math.abs(bc) + Math.abs(cb)) * al + (Math.abs(ca) + Math.abs(ac)) * bl + (Math.abs(ab) + Math.abs(ba)) * cl;
  const bound = INCIRCLE_BOUND * perm;
  if (det > bound + 1e-290 || -det > bound + 1e-290) return det > 0 ? 1 : -1;
  exactCalls.incircle++;
  const DX = big(dx), DY = big(dy);
  const A = big(ax) - DX, a = big(ay) - DY, B = big(bx) - DX, b = big(by) - DY, C = big(cx) - DX, c = big(cy) - DY;
  return sgn((A * A + a * a) * (B * c - C * b) + (B * B + b * b) * (C * a - A * c) + (C * C + c * c) * (A * b - B * a));
}
