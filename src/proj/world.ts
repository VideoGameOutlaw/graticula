import { DEG } from '../core/math.js';
import { newtonInverse, solve } from './numeric.js';
import type { Cut, Property, Raw, XY } from './types.js';

const PI = Math.PI, H = PI / 2;
const world: Cut = { kind: 'rect', lat0: -90, lat1: 90 };

/** A pseudocylindrical map given by x = l * X(t), y = Y(t), with parameter t(phi) and its inverse. */
function pseudo(property: Property, X: (t: number) => number, Y: (t: number) => number, T: (phi: number) => number,
  invT: (y: number) => number, phiOf: (t: number) => number, yMax: number): Raw {
  return {
    property, cut: world,
    fwd: (l, f): XY => {
      const t = T(f);
      return [l * X(t), Y(t)];
    },
    inv: (x, y) => {
      if (Math.abs(y) > yMax * (1 + 1e-12)) return null;
      const t = invT(Math.max(-yMax, Math.min(yMax, y))), w = X(t);
      const l = Math.abs(w) < 1e-14 ? 0 : x / w;
      return Math.abs(l) > PI * (1 + 1e-9) ? null : [l, phiOf(t)];
    },
  };
}

const asin = (x: number): number => Math.asin(Math.max(-1, Math.min(1, x)));

export function sinusoidal(): Raw {
  return pseudo('equal-area', Math.cos, t => t, f => f, y => y, t => t, H);
}

/** 2t + sin 2t = pi sin(phi); the cube-root start handles the flat spot at the pole. */
function mollweideTheta(phi: number): number {
  const a = Math.abs(phi), rhs = PI * Math.sin(a);
  if (H - a < 1e-9) return Math.sign(phi) * H;
  // Work with u = pi/2 - t near the pole, where 2t + sin 2t is flat.
  const d = PI * (1 - Math.cos(H - a));
  const u = solve(v => 2 * v - Math.sin(2 * v) - d, v => 2 - 2 * Math.cos(2 * v), 0, H, Math.cbrt(0.75 * d));
  return Math.sign(phi) * (rhs > 0 ? H - u : 0);
}

export function mollweide(): Raw {
  const k = (2 * Math.SQRT2) / PI;
  return pseudo('equal-area', t => k * Math.cos(t), t => Math.SQRT2 * Math.sin(t), mollweideTheta,
    y => asin(y / Math.SQRT2), t => asin((2 * t + Math.sin(2 * t)) / PI), Math.SQRT2);
}

export function eckert4(): Raw {
  const cx = 2 / Math.sqrt(PI * (4 + PI)), cy = 2 * Math.sqrt(PI / (4 + PI)), q = 2 + H;
  const g = (t: number): number => t + Math.sin(t) * Math.cos(t) + 2 * Math.sin(t);
  return pseudo('equal-area', t => cx * (1 + Math.cos(t)), t => cy * Math.sin(t), f => {
    const a = Math.abs(f);
    if (H - a < 1e-9) return Math.sign(f) * H;
    return Math.sign(f) * solve(t => g(t) - q * Math.sin(a), t => 2 * Math.cos(t) * (1 + Math.cos(t)), 0, H, a * 0.9);
  }, y => asin(y / cy), t => asin(g(t) / q), cy);
}

export function eckert6(): Raw {
  const k = Math.sqrt(2 + PI), q = 1 + H;
  return pseudo('equal-area', t => (1 + Math.cos(t)) / k, t => (2 * t) / k, f =>
    Math.sign(f) * solve(t => t + Math.sin(t) - q * Math.sin(Math.abs(f)), t => 1 + Math.cos(t), 0, H, Math.abs(f) * 0.9),
  y => (y * k) / 2, t => asin((t + Math.sin(t)) / q), PI / k);
}

export function kavrayskiy7(): Raw {
  return pseudo('compromise', f => 1.5 * Math.sqrt(1 / 3 - (f / PI) ** 2), f => f, f => f, y => y, t => t, H);
}

/** Equal Earth (Savric, Patterson, Jenny 2018). */
export function equalEarth(): Raw {
  const A = [1.340264, -0.081106, 0.000893, 0.003796], M = Math.sqrt(3) / 2;
  const Y = (t: number): number => {
    const u = t * t, v = u * u * u;
    return t * (A[0]! + A[1]! * u + v * (A[2]! + A[3]! * u));
  };
  const dY = (t: number): number => {
    const u = t * t, v = u * u * u;
    return A[0]! + 3 * A[1]! * u + v * (7 * A[2]! + 9 * A[3]! * u);
  };
  return pseudo('equal-area', t => Math.cos(t) / (M * dY(t)), Y, f => asin(M * Math.sin(f)),
    y => Math.sign(y) * solve(t => Y(t) - Math.abs(y), dY, 0, PI / 3, Math.abs(y) / 1.2),
    t => asin(Math.sin(t) / M), Y(PI / 3));
}

/** Quartic authalic. */
export function quarticAuthalic(): Raw {
  return pseudo('equal-area', t => Math.cos(2 * t) / Math.cos(t), t => 2 * Math.sin(t), f => f / 2,
    y => asin(y / 2), t => 2 * t, Math.SQRT2);
}

const ROBINSON_X = [1, 0.9986, 0.9954, 0.99, 0.9822, 0.973, 0.96, 0.9427, 0.9216, 0.8962, 0.8679, 0.835, 0.7986,
  0.7597, 0.7186, 0.6732, 0.6213, 0.5722, 0.5322];
const ROBINSON_Y = [0, 0.062, 0.124, 0.186, 0.248, 0.31, 0.372, 0.434, 0.4958, 0.5571, 0.6176, 0.6769, 0.7346,
  0.7903, 0.8435, 0.8936, 0.9394, 0.9761, 1];

/** Natural cubic spline through equally spaced values, returned with its derivative. */
function spline(v: readonly number[], even: boolean): (t: number) => [number, number] {
  // Mirror to both sides so that the curve is smooth across the equator.
  const n = v.length, full = [...v.slice(1).reverse().map(x => (even ? x : -x)), ...v];
  const N = full.length, m = new Array<number>(N).fill(0), c = new Array<number>(N).fill(0), d = new Array<number>(N).fill(0);
  for (let i = 1; i < N - 1; i++) {
    const r = 6 * (full[i + 1]! - 2 * full[i]! + full[i - 1]!), w = 4 - c[i - 1]!;
    c[i] = 1 / w; d[i] = (r - d[i - 1]!) / w;
  }
  for (let i = N - 2; i > 0; i--) m[i] = d[i]! - c[i]! * m[i + 1]!;
  return t => {
    const x = t + n - 1, i = Math.max(0, Math.min(N - 2, Math.floor(x))), u = x - i, w = 1 - u;
    const a = full[i]!, b = full[i + 1]!, ma = m[i]! / 6, mb = m[i + 1]! / 6;
    return [w * a + u * b + (w * w * w - w) * ma + (u * u * u - u) * mb,
      b - a + (1 - 3 * w * w) * ma + (3 * u * u - 1) * mb];
  };
}

/** Robinson's table, interpolated with a natural cubic spline. */
export function robinson(): Raw {
  const sx = spline(ROBINSON_X, true), sy = spline(ROBINSON_Y, false);
  const kx = 0.8487, ky = 1.3523, st = 5 * DEG;
  return pseudo('compromise', t => kx * sx(t)[0], t => ky * sy(t)[0], f => f / st,
    y => Math.sign(y) * solve(t => ky * sy(t)[0] - Math.abs(y), t => ky * sy(t)[1], 0, 18, (Math.abs(y) / ky) * 18),
    t => t * st, ky);
}

function numeric(property: Property, fwd: (l: number, f: number) => XY, guess: (x: number, y: number) => XY,
  cut: Cut = world): Raw {
  return {
    property, cut, fwd,
    inv: (x, y) => {
      const g = guess(x, y);
      for (const s of [1, 0.7, 0.4, 0.1]) {
        const r = newtonInverse(fwd, x, y, Math.max(-PI, Math.min(PI, g[0] * s)), Math.max(-1.5, Math.min(1.5, g[1] * s)));
        if (r && Math.abs(r[0]) <= PI * (1 + 1e-9)) return r;
      }
      return null;
    },
  };
}

function aitoffXY(l: number, f: number): XY {
  const c = Math.cos(f), a = Math.acos(Math.max(-1, Math.min(1, c * Math.cos(l / 2))));
  const s = Math.hypot(c * Math.sin(l / 2), Math.sin(f));
  const k = s < 1e-12 ? 1 : a / s;
  return [2 * k * c * Math.sin(l / 2), k * Math.sin(f)];
}

export function aitoff(): Raw { return numeric('compromise', aitoffXY, (x, y) => [x, y]); }

export function winkelTripel(): Raw {
  const c1 = 2 / PI;
  return numeric('compromise', (l, f) => {
    const a = aitoffXY(l, f);
    return [(a[0] + l * c1) / 2, (a[1] + f) / 2];
  }, (x, y) => [x / 0.818, y]);
}

export function hammer(): Raw {
  return {
    property: 'equal-area', cut: world,
    fwd: (l, f): XY => {
      const c = Math.cos(f), d = Math.sqrt(1 + c * Math.cos(l / 2));
      return [(2 * Math.SQRT2 * c * Math.sin(l / 2)) / d, (Math.SQRT2 * Math.sin(f)) / d];
    },
    inv: (x, y) => {
      const z2 = 1 - (x * x) / 16 - (y * y) / 4;
      if (z2 < 0.5 - 1e-12) return null;
      const z = Math.sqrt(z2);
      return [2 * Math.atan2(z * x, 2 * (2 * z2 - 1)), asin(z * y)];
    },
  };
}

/** Van der Grinten I. */
export function vanDerGrinten(): Raw {
  const fwd = (l: number, f: number): XY => {
    const t = asin(Math.abs((2 * f) / PI)), sf = Math.sign(f) || 1;
    if (Math.abs(f) < 1e-12) return [l, 0];
    if (Math.abs(l) < 1e-12 || t >= H - 1e-12) return [0, sf * PI * Math.tan(t / 2)];
    const A = Math.abs(PI / l - l / PI) / 2, G = Math.cos(t) / (Math.sin(t) + Math.cos(t) - 1);
    const P = G * (2 / Math.sin(t) - 1), Q = A * A + G, P2 = P * P, A2 = A * A;
    const x = (PI * (A * (G - P2) + Math.sqrt(Math.max(0, A2 * (G - P2) ** 2 - (P2 + A2) * (G * G - P2))))) / (P2 + A2);
    const y = (PI * Math.abs(P * Q - A * Math.sqrt(Math.max(0, (A2 + 1) * (P2 + A2) - Q * Q)))) / (P2 + A2);
    return [Math.sign(l) * x, sf * y];
  };
  return numeric('compromise', fwd, (x, y) => [x, Math.max(-1.3, Math.min(1.3, y * 0.8))]);
}

/** Lagrange's conformal map of the world in a circle. */
export function lagrange(): Raw {
  return {
    property: 'conformal', cut: { kind: 'rect', lat0: -89.9, lat1: 89.9 },
    fwd: (l, f): XY => {
      const s = Math.sin(f);
      if (Math.abs(s) === 1) return [0, 2 * s];
      const v = Math.sqrt(Math.sqrt((1 + s) / (1 - s))), c = (v + 1 / v) / 2 + Math.cos(l / 2);
      return [(2 * Math.sin(l / 2)) / c, (v - 1 / v) / c];
    },
    inv: (x, y) => {
      const x2 = x * x, p = (2 + y) ** 2 + x2, q = (2 - y) ** 2 + x2;
      if (x2 + y * y > 4 * (1 + 1e-12)) return null;
      if (q === 0) return [0, H];
      const t = p / q;
      return [2 * Math.atan2(4 * x, 4 - x2 - y * y), 2 * Math.atan(t) - H];
    },
  };
}
