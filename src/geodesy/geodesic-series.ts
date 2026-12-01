import { poly } from '../core/math.js';

/**
 * Sixth-order series for the geodesic integrals, from C. F. F. Karney, "Algorithms for geodesics",
 * J. Geodesy 87, 43-55 (2013), equations (15)-(25) and (52)-(66). Each row lists numerators from the
 * highest power down, followed by the common denominator.
 */
const ORDER = 6;

const A1 = [1, 4, 64, 0, 256];
const A2 = [-11, -28, -192, 0, 256];
const C1 = [-1, 6, -16, 32, -9, 64, -128, 2048, 9, -16, 768, 3, -5, 512, -7, 1280, -7, 2048];
const C1P = [205, -432, 768, 1536, 4005, -4736, 3840, 12288, -225, 116, 384, -7173, 2695, 7680,
  3467, 7680, 38081, 61440];
const C2 = [1, 2, 16, 32, 35, 64, 384, 2048, 15, 80, 768, 7, 35, 512, 63, 1280, 77, 2048];
const A3 = [-3, 128, -2, -3, 64, -1, -3, -1, 16, 3, -1, -2, 8, 1, -1, 2, 1, 1];
const C3 = [3, 128, 2, 5, 128, -1, 3, 3, 64, -1, 0, 1, 8, -1, 1, 4,
  5, 256, 1, 3, 128, -3, -2, 3, 64, 1, -3, 2, 32,
  7, 512, -10, 9, 384, 5, -9, 5, 192,
  7, 512, -14, 7, 512,
  21, 2560];
const C4 = [97, 15015, 1088, 156, 45045, -224, -4784, 1573, 45045,
  -10656, 14144, -4576, -858, 45045, 64, 624, -4576, 6864, -3003, 15015,
  100, 208, 572, 3432, -12012, 30030, 45045,
  1, 9009, -2944, 468, 135135, 5792, 1040, -1287, 135135,
  5952, -11648, 9152, -2574, 135135, -64, -624, 4576, -6864, 3003, 135135,
  8, 10725, 1856, -936, 225225, -8448, 4992, -1144, 225225, -1440, 4160, -4576, 1716, 225225,
  -136, 63063, 1024, -208, 105105, 3584, -3328, 1144, 315315,
  -128, 135135, -2560, 832, 405405,
  128, 99099];

function half(row: readonly number[], eps: number): number {
  return poly(row, eps * eps, 0, 3) / row[4]!;
}

export function a1m1(eps: number): number { return (half(A1, eps) + eps) / (1 - eps); }
export function a2m1(eps: number): number { return (half(A2, eps) - eps) / (1 + eps); }

function fourier(row: readonly number[], eps: number): number[] {
  const out = new Array<number>(ORDER + 1).fill(0);
  let o = 0, d = eps;
  for (let l = 1; l <= ORDER; l++) {
    const m = (ORDER - l) >> 1;
    out[l] = (d * poly(row, eps * eps, o, m)) / row[o + m + 1]!;
    o += m + 2;
    d *= eps;
  }
  return out;
}

export function c1(eps: number): number[] { return fourier(C1, eps); }
export function c1p(eps: number): number[] { return fourier(C1P, eps); }
export function c2(eps: number): number[] { return fourier(C2, eps); }

/** A3 as a polynomial in eps with coefficients fixed by the third flattening n. */
export function a3Coefficients(n: number): number[] {
  const out: number[] = [];
  let o = 0;
  for (let j = ORDER - 1; j >= 0; j--) {
    const m = Math.min(ORDER - j - 1, j);
    out.push(poly(A3, n, o, m) / A3[o + m + 1]!);
    o += m + 2;
  }
  return out;
}

export function c3Coefficients(n: number): number[] {
  const out: number[] = [];
  let o = 0;
  for (let l = 1; l < ORDER; l++) {
    for (let j = ORDER - 1; j >= l; j--) {
      const m = Math.min(ORDER - j - 1, j);
      out.push(poly(C3, n, o, m) / C3[o + m + 1]!);
      o += m + 2;
    }
  }
  return out;
}

export function c4Coefficients(n: number): number[] {
  const out: number[] = [];
  let o = 0;
  for (let l = 0; l < ORDER; l++) {
    for (let j = ORDER - 1; j >= l; j--) {
      const m = ORDER - j - 1;
      out.push(poly(C4, n, o, m) / C4[o + m + 1]!);
      o += m + 2;
    }
  }
  return out;
}

export function c3(c3x: readonly number[], eps: number): number[] {
  const out = new Array<number>(ORDER).fill(0);
  let mult = 1, o = 0;
  for (let l = 1; l < ORDER; l++) {
    const m = ORDER - l - 1;
    mult *= eps;
    out[l] = mult * poly(c3x, eps, o, m);
    o += m + 1;
  }
  return out;
}

export function c4(c4x: readonly number[], eps: number): number[] {
  const out = new Array<number>(ORDER).fill(0);
  let mult = 1, o = 0;
  for (let l = 0; l < ORDER; l++) {
    const m = ORDER - l - 1;
    out[l] = mult * poly(c4x, eps, o, m);
    o += m + 1;
    mult *= eps;
  }
  return out;
}

/** Clenshaw sum of c[l] sin(2 l x) (l >= 1), or of c[l] cos((2l+1) x) (l >= 0) when `cosine`. */
export function clenshaw(cosine: boolean, s: number, c: number, coef: readonly number[]): number {
  let k = coef.length;
  let n = k - (cosine ? 0 : 1);
  const ar = 2 * (c - s) * (c + s);
  let y0 = n & 1 ? coef[--k]! : 0, y1 = 0;
  n = Math.floor(n / 2);
  while (n--) {
    y1 = ar * y0 - y1 + coef[--k]!;
    y0 = ar * y1 - y0 + coef[--k]!;
  }
  return cosine ? c * (y0 - y1) : 2 * s * c * y0;
}
