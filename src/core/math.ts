/** Angle and floating-point helpers shared by the geodesy and projection code. Degrees unless noted. */

export const DEG = Math.PI / 180;
export const RAD = 180 / Math.PI;

export interface TwoSum { readonly s: number; readonly e: number }

/** Error-free transformation: u + v = s + e exactly (Knuth). */
function twoSum(u: number, v: number): TwoSum {
  const s = u + v;
  const up = s - v;
  const vpp = s - up;
  return { s, e: -(up - u + (vpp - v)) };
}

/** Reduce to the interval [-180, 180]; the sign of 180 is kept. */
export function wrapDeg(x: number): number {
  let y = x % 360;
  if (y > 180) y -= 360;
  else if (y < -180) y += 360;
  return y;
}

/** Longitude reduced to [-180, 180). */
export function normLon(x: number): number {
  const y = wrapDeg(x);
  return y === 180 ? -180 : y;
}

/** y - x reduced to [-180, 180], together with the rounding error of that difference. */
export function angDiff(x: number, y: number): TwoSum {
  const a = twoSum(wrapDeg(-x), wrapDeg(y));
  let d = wrapDeg(a.s);
  const r = twoSum(d, a.e);
  d = r.s;
  if (d === 0 || Math.abs(d) === 180) {
    // Pick the sign that the unrounded difference has.
    const ref = a.e === 0 ? y - x : -a.e;
    d = Math.abs(d) * (ref < 0 || Object.is(ref, -0) ? -1 : 1);
  }
  return { s: d, e: r.e };
}

/** Flush tiny angles so that underflow cannot spoil symmetric cases. */
export function angRound(x: number): number {
  const z = 1 / 16;
  let y = Math.abs(x);
  y = y < z ? z - (z - y) : y;
  return x < 0 ? -y : y;
}

export interface SinCos { readonly s: number; readonly c: number }

/** sin and cos of degrees, exact at multiples of 90 (and of 30 for the half values). */
export function sincosd(x: number): SinCos {
  const d = x % 360;
  const q = quadrant(d);
  return rotateQuadrant((d - 90 * q) * DEG, q, d);
}

/** sincosd(x + t) where t is a small correction. */
export function sincosde(x: number, t: number): SinCos {
  const d = x % 360;
  const q = quadrant(d);
  return rotateQuadrant(angRound(d - 90 * q + t) * DEG, q, d);
}

// Halves round away from zero, so that x and -x reduce to opposite angles and give the same digits.
const quadrant = (d: number): number => Math.sign(d) * Math.round(Math.abs(d) / 90);

function rotateQuadrant(r: number, q: number, orig: number): SinCos {
  const sr = Math.sin(r), cr = Math.cos(r);
  let s: number, c: number;
  switch (((q % 4) + 4) % 4) {
    case 0: s = sr; c = cr; break;
    case 1: s = cr; c = -sr; break;
    case 2: s = -sr; c = -cr; break;
    default: s = -cr; c = sr; break;
  }
  if (s === 0) s = orig < 0 || Object.is(orig, -0) ? -0 : 0;
  return { s, c: c + 0 };
}

/** atan2 in degrees, accurate near multiples of 90. */
export function atan2d(y: number, x: number): number {
  let q = 0;
  if (Math.abs(y) > Math.abs(x)) { const t = x; x = y; y = t; q = 2; }
  if (x < 0 || Object.is(x, -0)) { x = -x; q++; }
  const ang = Math.atan2(y, x) * RAD;
  switch (q) {
    case 1: return (y < 0 || Object.is(y, -0) ? -180 : 180) - ang;
    case 2: return 90 - ang;
    case 3: return -90 + ang;
    default: return ang;
  }
}

/** e * atanh(e * x) for e2 > 0, or the atan continuation when the ellipsoid is prolate (e2 < 0). */
function eatanhe(x: number, es: number): number {
  return es > 0 ? es * Math.atanh(es * x) : -es * Math.atan(es * x);
}

/** tan of the conformal latitude from tan of the geographic latitude. es carries the sign of e2. */
export function taupf(tau: number, es: number): number {
  if (!Number.isFinite(tau)) return tau;
  const tau1 = Math.hypot(1, tau);
  const sig = Math.sinh(eatanhe(tau / tau1, es));
  return Math.hypot(1, sig) * tau - sig * tau1;
}

/** Inverse of taupf by Newton iteration. */
export function tauf(taup: number, es: number): number {
  const e2m = 1 - es * Math.abs(es);
  const tol = Math.sqrt(Number.EPSILON) / 10;
  const tmax = 2 / Math.sqrt(Number.EPSILON);
  let tau = Math.abs(taup) > 70 ? taup * Math.exp(eatanhe(1, es)) : taup / e2m;
  if (!(Math.abs(tau) < tmax)) return tau;
  for (let i = 0; i < 6; i++) {
    const taupa = taupf(tau, es);
    const dtau = ((taup - taupa) * (1 + e2m * tau * tau)) /
      (e2m * Math.hypot(1, tau) * Math.hypot(1, taupa));
    tau += dtau;
    if (!(Math.abs(dtau) >= tol * Math.max(1, Math.abs(taup)))) break;
  }
  return tau;
}

export function clamp(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x;
}

/** Horner evaluation with the highest order coefficient first. */
export function poly(c: readonly number[], x: number, from = 0, n = c.length - 1): number {
  let y = n < 0 ? 0 : c[from]!;
  for (let i = 1; i <= n; i++) y = y * x + c[from + i]!;
  return y;
}
