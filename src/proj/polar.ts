import { DEG, RAD, taupf, tauf, wrapDeg } from '../core/math.js';
import { Ellipsoid } from '../geodesy/ellipsoid.js';

/** Polar aspect of the ellipsoidal stereographic projection. */
export class PolarStereographic {
  private readonly c: number;
  constructor(readonly e: Ellipsoid, readonly k0: number) {
    this.c = (1 - e.f) * Math.exp(e.es > 0 ? e.es * Math.atanh(e.es) : -e.es * Math.atan(e.es));
  }

  forward(north: boolean, lat: number, lon: number): { x: number; y: number; gamma: number; k: number } {
    const la = north ? lat : -lat;
    const { e } = this;
    const tau = la >= 90 ? Infinity : Math.tan(la * DEG);
    const taup = taupf(tau, e.es);
    let rho = Math.hypot(1, taup) + Math.abs(taup);
    rho = taup >= 0 ? (la >= 90 ? 0 : 1 / rho) : rho;
    rho *= (2 * this.k0 * e.a) / this.c;
    const sec = Math.hypot(1, tau);
    const k = la >= 90 ? this.k0 : (rho / e.a) * sec * Math.sqrt(1 - e.e2 + e.e2 / (sec * sec));
    const l = wrapDeg(lon) * DEG;
    return { x: rho * Math.sin(l), y: rho * (north ? -Math.cos(l) : Math.cos(l)), gamma: wrapDeg(north ? lon : -lon), k };
  }

  reverse(north: boolean, x: number, y: number): { lat: number; lon: number; gamma: number; k: number } {
    const { e } = this;
    const rho = Math.hypot(x, y);
    const t = rho / ((2 * this.k0 * e.a) / this.c);
    const taup = t === 0 ? Infinity : (1 / t - t) / 2;
    const tau = tauf(taup, e.es);
    const sec = Math.hypot(1, tau);
    const k = rho === 0 ? this.k0 : (rho / e.a) * sec * Math.sqrt(1 - e.e2 + e.e2 / (sec * sec));
    const la = Math.atan(tau) * RAD;
    const lon = rho === 0 ? 0 : Math.atan2(x, north ? -y : y) * RAD;
    return { lat: north ? la : -la, lon, gamma: north ? lon : -lon, k };
  }
}

