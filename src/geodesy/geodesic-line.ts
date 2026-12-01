import { angRound, atan2d, sincosd, wrapDeg } from '../core/math.js';
import type { Geodesic } from './geodesic.js';
import { a1m1, a2m1, c1, c1p, c2, clenshaw } from './geodesic-series.js';

const TINY = Math.sqrt(2 ** -1022);

export interface LinePoint {
  lat2: number; lon2: number; azi2: number; a12: number; m12: number; S12: number;
}

/** A geodesic with its constants precomputed, so many points along it are cheap. */
export class GeodesicLine {
  readonly lat1: number;
  readonly azi1: number;
  private readonly salp0: number;
  private readonly calp0: number;
  private readonly ssig1: number;
  private readonly csig1: number;
  private readonly somg1: number;
  private readonly comg1: number;
  private readonly salp1: number;
  private readonly calp1: number;
  private readonly dn1: number;
  private readonly k2: number;
  private readonly A1: number;
  private readonly C1: number[];
  private readonly C1p: number[];
  private readonly B11: number;
  private readonly stau1: number;
  private readonly ctau1: number;
  private readonly A2: number;
  private readonly C2: number[];
  private readonly B21: number;
  private readonly A3c: number;
  private readonly C3: number[];
  private readonly B31: number;
  private readonly A4: number;
  private readonly C4: number[];
  private readonly B41: number;

  constructor(private readonly g: Geodesic, lat1: number, readonly lon1: number, azi1: number) {
    if (!(Math.abs(lat1) <= 90)) throw new RangeError('latitude outside [-90, 90]');
    this.lat1 = lat1;
    this.azi1 = wrapDeg(azi1);
    const al = sincosd(angRound(this.azi1));
    this.salp1 = al.s; this.calp1 = al.c;
    const la = sincosd(angRound(lat1));
    let sbet1 = la.s * g.f1;
    const h = Math.hypot(sbet1, la.c);
    sbet1 /= h;
    const cbet1 = Math.max(TINY, la.c / h);
    this.dn1 = Math.sqrt(1 + g.ep2 * sbet1 * sbet1);
    this.salp0 = this.salp1 * cbet1;
    this.calp0 = Math.hypot(this.calp1, this.salp1 * sbet1);
    this.somg1 = this.salp0 * sbet1;
    const c = sbet1 !== 0 || this.calp1 !== 0 ? cbet1 * this.calp1 : 1;
    this.comg1 = c;
    const t = Math.hypot(sbet1, c);
    this.ssig1 = sbet1 / t; this.csig1 = c / t;
    this.k2 = this.calp0 * this.calp0 * g.ep2;
    const eps = this.k2 / (2 * (1 + Math.sqrt(1 + this.k2)) + this.k2);
    this.A1 = a1m1(eps); this.C1 = c1(eps);
    this.B11 = clenshaw(false, this.ssig1, this.csig1, this.C1);
    const sb = Math.sin(this.B11), cb = Math.cos(this.B11);
    this.stau1 = this.ssig1 * cb + this.csig1 * sb;
    this.ctau1 = this.csig1 * cb - this.ssig1 * sb;
    this.C1p = c1p(eps);
    this.A2 = a2m1(eps); this.C2 = c2(eps);
    this.B21 = clenshaw(false, this.ssig1, this.csig1, this.C2);
    this.C3 = g.c3f(eps);
    this.A3c = -g.f * this.salp0 * g.a3f(eps);
    this.B31 = clenshaw(false, this.ssig1, this.csig1, this.C3);
    this.C4 = g.c4f(eps);
    this.A4 = g.a * g.a * this.calp0 * this.salp0 * g.e2;
    this.B41 = clenshaw(true, this.ssig1, this.csig1, this.C4);
  }

  /** The point s12 metres along the line (negative goes backwards). */
  position(s12: number): LinePoint {
    const g = this.g;
    const tau12 = s12 / (g.b * (1 + this.A1));
    const s = Math.sin(tau12), c = Math.cos(tau12);
    let B12 = -clenshaw(false, this.stau1 * c + this.ctau1 * s, this.ctau1 * c - this.stau1 * s, this.C1p);
    let sig12 = tau12 - (B12 - this.B11);
    let ssig12 = Math.sin(sig12), csig12 = Math.cos(sig12);
    if (Math.abs(g.f) > 0.01) {
      // One Newton correction keeps full accuracy at large flattening.
      const ss = this.ssig1 * csig12 + this.csig1 * ssig12, cs = this.csig1 * csig12 - this.ssig1 * ssig12;
      B12 = clenshaw(false, ss, cs, this.C1);
      const serr = (1 + this.A1) * (sig12 + (B12 - this.B11)) - s12 / g.b;
      sig12 -= serr / Math.sqrt(1 + this.k2 * ss * ss);
      ssig12 = Math.sin(sig12); csig12 = Math.cos(sig12);
    }
    const ssig2 = this.ssig1 * csig12 + this.csig1 * ssig12;
    let csig2 = this.csig1 * csig12 - this.ssig1 * ssig12;
    const dn2 = Math.sqrt(1 + this.k2 * ssig2 * ssig2);
    B12 = clenshaw(false, ssig2, csig2, this.C1);
    const AB1 = (1 + this.A1) * (B12 - this.B11);
    const sbet2 = this.calp0 * ssig2;
    let cbet2 = Math.hypot(this.salp0, this.calp0 * csig2);
    if (cbet2 === 0) cbet2 = csig2 = TINY;
    const salp2 = this.salp0, calp2 = this.calp0 * csig2;

    const somg2 = this.salp0 * ssig2, comg2 = csig2;
    const E = this.salp0 < 0 || Object.is(this.salp0, -0) ? -1 : 1;
    const omg12 = E * (sig12 - (Math.atan2(ssig2, csig2) - Math.atan2(this.ssig1, this.csig1)) +
      (Math.atan2(E * somg2, comg2) - Math.atan2(E * this.somg1, this.comg1)));
    const lam12 = omg12 + this.A3c * (sig12 + (clenshaw(false, ssig2, csig2, this.C3) - this.B31));
    const lon2 = wrapDeg(wrapDeg(this.lon1) + wrapDeg(lam12 * (180 / Math.PI)));

    const AB2 = (1 + this.A2) * (clenshaw(false, ssig2, csig2, this.C2) - this.B21);
    const J12 = (this.A1 - this.A2) * sig12 + (AB1 - AB2);
    const m12 = g.b * (dn2 * (this.csig1 * ssig2) - this.dn1 * (this.ssig1 * csig2) - this.csig1 * csig2 * J12);

    const B42 = clenshaw(true, ssig2, csig2, this.C4);
    let salp12: number, calp12: number;
    if (this.calp0 === 0 || this.salp0 === 0) {
      salp12 = salp2 * this.calp1 - calp2 * this.salp1;
      calp12 = calp2 * this.calp1 + salp2 * this.salp1;
    } else {
      salp12 = this.calp0 * this.salp0 * (csig12 <= 0
        ? this.csig1 * (1 - csig12) + ssig12 * this.ssig1
        : ssig12 * ((this.csig1 * ssig12) / (1 + csig12) + this.ssig1));
      calp12 = this.salp0 ** 2 + this.calp0 ** 2 * this.csig1 * csig2;
    }
    return {
      lat2: atan2d(sbet2, g.f1 * cbet2), lon2, azi2: atan2d(salp2, calp2),
      a12: sig12 * (180 / Math.PI), m12,
      S12: g.c2 * Math.atan2(salp12, calp12) + this.A4 * (B42 - this.B41),
    };
  }

  /** Evenly spaced points including both ends, as [lon, lat]. */
  sample(length: number, segments: number): [number, number][] {
    const out: [number, number][] = [];
    for (let i = 0; i <= segments; i++) {
      const p = this.position((length * i) / segments);
      out.push([p.lon2, p.lat2]);
    }
    return out;
  }
}
