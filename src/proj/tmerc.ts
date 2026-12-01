import { DEG, RAD, angDiff, tauf, taupf, wrapDeg } from '../core/math.js';
import { kruegerAlpha, kruegerBeta, rectifyingRadius } from '../geodesy/auxlat.js';
import { Ellipsoid } from '../geodesy/ellipsoid.js';

export interface TmPoint { x: number; y: number; gamma: number; k: number }

/** Transverse Mercator by the sixth-order Krueger series, with convergence and scale from the same sums. */
export class TransverseMercator {
  private readonly alpha: number[];
  private readonly beta: number[];
  private readonly a1: number;

  constructor(readonly e: Ellipsoid, readonly k0 = 1) {
    this.alpha = kruegerAlpha(e.n);
    this.beta = kruegerBeta(e.n);
    this.a1 = rectifyingRadius(e);
  }

  forward(lon0: number, lat: number, lon: number): TmPoint {
    const { e } = this;
    let l = angDiff(lon0, lon).s;
    const ls = l < 0 ? -1 : 1, bs = lat < 0 ? -1 : 1;
    l *= ls;
    const la = lat * bs;
    const back = l > 90;
    if (back) l = 180 - l;
    const sl = l === 90 ? 1 : Math.sin(l * DEG), cl = l === 90 ? 0 : Math.cos(l * DEG);
    let xip: number, etap: number, gamma: number, k: number;
    if (la === 90) {
      xip = Math.PI / 2; etap = 0; gamma = l; k = this.polarScale();
    } else {
      const tau = Math.tan(la * DEG), taup = taupf(tau, e.es);
      xip = Math.atan2(taup, cl);
      etap = Math.asinh(sl / Math.hypot(taup, cl));
      gamma = Math.atan2(sl * taup, cl * Math.hypot(1, taup)) * RAD;
      const s2 = tau * tau;
      k = Math.sqrt(1 - e.e2 + e.e2 / (1 + s2)) * Math.sqrt(1 + s2) / Math.hypot(taup, cl);
    }
    const r = this.series(xip, etap, this.alpha, 1);
    gamma += Math.atan2(r.di, r.dr) * RAD;
    const a1 = this.a1 * this.k0;
    const kk = k * Math.hypot(r.dr, r.di) * (this.a1 / e.a) * this.k0;
    const xi = back ? Math.PI - r.xi : r.xi;
    if (back) gamma = 180 - gamma;
    return { x: a1 * r.eta * ls, y: a1 * xi * bs, gamma: wrapDeg(gamma * ls * bs), k: kk };
  }

  reverse(lon0: number, x: number, y: number): { lat: number; lon: number; gamma: number; k: number } {
    const { e } = this;
    const a1 = this.a1 * this.k0;
    let xi = y / a1, eta = x / a1;
    const bs = xi < 0 ? -1 : 1, ls = eta < 0 ? -1 : 1;
    xi *= bs; eta *= ls;
    const back = xi > Math.PI / 2;
    if (back) xi = Math.PI - xi;
    const r = this.series(xi, eta, this.beta, -1);
    let gamma = -Math.atan2(r.di, r.dr) * RAD;
    let k = this.a1 / e.a / Math.hypot(r.dr, r.di);
    const s = Math.sinh(r.eta), c = Math.max(0, Math.cos(r.xi)), h = Math.hypot(s, c);
    let lat: number, lon: number;
    if (h !== 0) {
      lon = Math.atan2(s, c) * RAD;
      const sxip = Math.sin(r.xi);
      const tau = tauf(sxip / h, e.es);
      gamma += Math.atan2(sxip * Math.tanh(r.eta), c) * RAD;
      lat = Math.atan(tau) * RAD;
      k *= Math.sqrt(1 - e.e2 + e.e2 / (1 + tau * tau)) * Math.hypot(1, tau) * h;
    } else {
      lat = 90; lon = 0; k *= this.polarScale();
    }
    lat *= bs;
    if (back) { lon = 180 - lon; gamma = 180 - gamma; }
    return { lat, lon: wrapDeg(lon0 + lon * ls), gamma: wrapDeg(gamma * bs * ls), k: k * this.k0 };
  }

  private polarScale(): number {
    const { e } = this;
    return Math.exp(e.es > 0 ? e.es * Math.atanh(e.es) : -e.es * Math.atan(e.es)) * Math.sqrt(1 - e.e2);
  }

  /** xi + i eta plus the complex sine series, and its complex derivative (as dr - i di). */
  private series(xip: number, etap: number, c: readonly number[], sign: 1 | -1): {
    xi: number; eta: number; dr: number; di: number;
  } {
    let xi = xip, eta = etap, dr = 1, di = 0;
    for (let j = 1; j <= 6; j++) {
      const s = Math.sin(2 * j * xip), k = Math.cos(2 * j * xip), sh = Math.sinh(2 * j * etap), ch = Math.cosh(2 * j * etap);
      const q = sign * c[j]!;
      xi += q * s * ch; eta += q * k * sh;
      dr += 2 * j * q * k * ch; di += 2 * j * q * s * sh;
    }
    return { xi, eta, dr, di };
  }
}
