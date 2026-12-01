import { angDiff, angRound, atan2d, poly, sincosd, sincosde, wrapDeg } from '../core/math.js';
import { Ellipsoid, WGS84 } from './ellipsoid.js';
import { GeodesicLine } from './geodesic-line.js';
import {
  a1m1, a2m1, a3Coefficients, c1, c2, c3, c3Coefficients, c4, c4Coefficients, clenshaw,
} from './geodesic-series.js';

const TINY = Math.sqrt(2 ** -1022);
const TOL0 = Number.EPSILON;
const TOL1 = 200 * TOL0;
const TOL2 = Math.sqrt(TOL0);
const TOLB = TOL0 * TOL2;
const XTHRESH = 1000 * TOL2;

export interface InverseResult {
  /** Distance in metres. */
  readonly s12: number;
  /** Forward azimuths at both ends, degrees clockwise from north. */
  readonly azi1: number;
  readonly azi2: number;
  /** Arc length on the auxiliary sphere, degrees. */
  readonly a12: number;
  /** Reduced length in metres. */
  readonly m12: number;
  /** Signed area between the geodesic and the equator, square metres. */
  readonly S12: number;
  /** Newton iterations spent; 0 when a closed form or short-line solution was used. */
  readonly iterations: number;
}

interface Lengths { s12b: number; m12b: number; m0: number; M12: number; M21: number }
interface Start { sig12: number; salp1: number; calp1: number; salp2: number; calp2: number; dnm: number }
interface Lam {
  lam12: number; salp2: number; calp2: number; sig12: number;
  ssig1: number; csig1: number; ssig2: number; csig2: number; eps: number; domg12: number; dlam12: number;
}

/** Root of the quartic that solves the astroid problem for nearly antipodal points. */
function astroid(x: number, y: number): number {
  const p = x * x, q = y * y, r = (p + q - 1) / 6;
  if (q === 0 && r <= 0) return 0;
  const S = (p * q) / 4, r2 = r * r, r3 = r * r2, disc = S * (S + 2 * r3);
  let u = r;
  if (disc >= 0) {
    let T3 = S + r3;
    T3 += T3 < 0 ? -Math.sqrt(disc) : Math.sqrt(disc);
    const T = Math.cbrt(T3);
    u += T + (T !== 0 ? r2 / T : 0);
  } else {
    const ang = Math.atan2(Math.sqrt(-disc), -(S + r3));
    u += 2 * r * Math.cos(ang / 3);
  }
  const v = Math.sqrt(u * u + q);
  const uv = u < 0 ? q / (v - u) : u + v;
  const w = (uv - q) / (2 * v);
  return uv / (Math.sqrt(uv + w * w) + w);
}

/** Geodesic problems on an ellipsoid of revolution, after Karney (2013). */
export class Geodesic {
  readonly a: number;
  readonly f: number;
  readonly f1: number;
  readonly b: number;
  readonly e2: number;
  readonly ep2: number;
  readonly n: number;
  /** Authalic radius squared. */
  readonly c2: number;
  private readonly etol2: number;
  private readonly a3x: number[];
  private readonly c3x: number[];
  private readonly c4x: number[];

  constructor(readonly ellipsoid: Ellipsoid = WGS84) {
    const { a, f, b, e2, ep2, n } = ellipsoid;
    this.a = a; this.f = f; this.f1 = 1 - f; this.b = b; this.e2 = e2; this.ep2 = ep2; this.n = n;
    this.c2 = ellipsoid.area / (4 * Math.PI);
    this.etol2 = (0.1 * TOL2) /
      Math.sqrt((Math.max(0.001, Math.abs(f)) * Math.min(1, 1 - f / 2)) / 2);
    this.a3x = a3Coefficients(n);
    this.c3x = c3Coefficients(n);
    this.c4x = c4Coefficients(n);
  }

  a3f(eps: number): number { return poly(this.a3x, eps); }
  c3f(eps: number): number[] { return c3(this.c3x, eps); }
  c4f(eps: number): number[] { return c4(this.c4x, eps); }

  /** Line through (lat1, lon1) with the given azimuth. */
  line(lat1: number, lon1: number, azi1: number): GeodesicLine {
    return new GeodesicLine(this, lat1, lon1, azi1);
  }

  /** Line joining two points; `length` holds its extent in metres. */
  inverseLine(lat1: number, lon1: number, lat2: number, lon2: number): { line: GeodesicLine; length: number } {
    const r = this.inverse(lat1, lon1, lat2, lon2);
    return { line: new GeodesicLine(this, lat1, lon1, r.azi1), length: r.s12 };
  }

  /** Point reached after s12 metres. */
  direct(lat1: number, lon1: number, azi1: number, s12: number): {
    lat2: number; lon2: number; azi2: number; a12: number; m12: number; S12: number;
  } {
    return this.line(lat1, lon1, azi1).position(s12);
  }

  private lengths(eps: number, sig12: number, ssig1: number, csig1: number, dn1: number,
    ssig2: number, csig2: number, dn2: number, cbet1: number, cbet2: number, scales: boolean): Lengths {
    const A1 = a1m1(eps), C1 = c1(eps), A2 = a2m1(eps), C2 = c2(eps);
    const m0 = A1 - A2, a1 = 1 + A1, a2 = 1 + A2;
    const B1 = clenshaw(false, ssig2, csig2, C1) - clenshaw(false, ssig1, csig1, C1);
    const B2 = clenshaw(false, ssig2, csig2, C2) - clenshaw(false, ssig1, csig1, C2);
    const s12b = a1 * (sig12 + B1);
    const J12 = m0 * sig12 + (a1 * B1 - a2 * B2);
    const m12b = dn2 * (csig1 * ssig2) - dn1 * (ssig1 * csig2) - csig1 * csig2 * J12;
    let M12 = 1, M21 = 1;
    if (scales) {
      const csig12 = csig1 * csig2 + ssig1 * ssig2;
      const t = (this.ep2 * (cbet1 - cbet2) * (cbet1 + cbet2)) / (dn1 + dn2);
      M12 = csig12 + ((t * ssig2 - csig2 * J12) * ssig1) / dn1;
      M21 = csig12 - ((t * ssig1 - csig1 * J12) * ssig2) / dn2;
    }
    return { s12b, m12b, m0, M12, M21 };
  }

  private start(sbet1: number, cbet1: number, dn1: number, sbet2: number, cbet2: number, dn2: number,
    lam12: number, slam12: number, clam12: number): Start {
    let sig12 = -1, salp1: number, calp1: number, salp2 = 0, calp2 = 0, dnm = 0;
    const sbet12 = sbet2 * cbet1 - cbet2 * sbet1;
    const cbet12 = cbet2 * cbet1 + sbet2 * sbet1;
    const sbet12a = sbet2 * cbet1 + cbet2 * sbet1;
    const short = cbet12 >= 0 && sbet12 < 0.5 && cbet2 * lam12 < 0.5;
    let somg12: number, comg12: number;
    if (short) {
      let sbetm2 = (sbet1 + sbet2) ** 2;
      sbetm2 /= sbetm2 + (cbet1 + cbet2) ** 2;
      dnm = Math.sqrt(1 + this.ep2 * sbetm2);
      const omg12 = lam12 / (this.f1 * dnm);
      somg12 = Math.sin(omg12); comg12 = Math.cos(omg12);
    } else {
      somg12 = slam12; comg12 = clam12;
    }
    salp1 = cbet2 * somg12;
    calp1 = comg12 >= 0
      ? sbet12 + (cbet2 * sbet1 * somg12 * somg12) / (1 + comg12)
      : sbet12a - (cbet2 * sbet1 * somg12 * somg12) / (1 - comg12);
    const ssig12 = Math.hypot(salp1, calp1);
    const csig12 = sbet1 * sbet2 + cbet1 * cbet2 * comg12;
    if (short && ssig12 < this.etol2) {
      salp2 = cbet1 * somg12;
      calp2 = sbet12 - cbet1 * sbet2 * (comg12 >= 0 ? (somg12 * somg12) / (1 + comg12) : 1 - comg12);
      const t = Math.hypot(salp2, calp2);
      salp2 /= t; calp2 /= t;
      sig12 = Math.atan2(ssig12, csig12);
    } else if (Math.abs(this.n) > 0.1 || csig12 >= 0 ||
      ssig12 >= 6 * Math.abs(this.n) * Math.PI * cbet1 * cbet1) {
      // The spherical estimate is good enough for Newton's method.
    } else {
      let x: number, y: number, lamscale: number, betscale: number;
      const lam12x = Math.atan2(-slam12, -clam12);
      if (this.f >= 0) {
        const k2 = sbet1 * sbet1 * this.ep2;
        const eps = k2 / (2 * (1 + Math.sqrt(1 + k2)) + k2);
        lamscale = this.f * cbet1 * this.a3f(eps) * Math.PI;
        betscale = lamscale * cbet1;
        x = lam12x / lamscale; y = sbet12a / betscale;
      } else {
        const cbet12a = cbet2 * cbet1 - sbet2 * sbet1;
        const bet12a = Math.atan2(sbet12a, cbet12a);
        const L = this.lengths(this.n, Math.PI + bet12a, sbet1, -cbet1, dn1, sbet2, cbet2, dn2, cbet1, cbet2, false);
        x = -1 + L.m12b / (cbet1 * cbet2 * L.m0 * Math.PI);
        betscale = x < -0.01 ? sbet12a / x : -this.f * cbet1 * cbet1 * Math.PI;
        lamscale = betscale / cbet1;
        y = lam12x / lamscale;
      }
      if (y > -TOL1 && x > -1 - XTHRESH) {
        if (this.f >= 0) {
          salp1 = Math.min(1, -x); calp1 = -Math.sqrt(1 - salp1 * salp1);
        } else {
          calp1 = Math.max(x > -TOL1 ? 0 : -1, x); salp1 = Math.sqrt(1 - calp1 * calp1);
        }
      } else {
        const k = astroid(x, y);
        const omg12a = lamscale * (this.f >= 0 ? (-x * k) / (1 + k) : (-y * (1 + k)) / k);
        somg12 = Math.sin(omg12a); comg12 = -Math.cos(omg12a);
        salp1 = cbet2 * somg12;
        calp1 = sbet12a - (cbet2 * sbet1 * somg12 * somg12) / (1 - comg12);
      }
    }
    if (!(salp1 <= 0)) {
      const t = Math.hypot(salp1, calp1);
      salp1 /= t; calp1 /= t;
    } else {
      salp1 = 1; calp1 = 0;
    }
    return { sig12, salp1, calp1, salp2, calp2, dnm };
  }

  private lambda(sbet1: number, cbet1: number, dn1: number, sbet2: number, cbet2: number, dn2: number,
    salp1: number, calp1: number, slam120: number, clam120: number, diff: boolean): Lam {
    if (sbet1 === 0 && calp1 === 0) calp1 = -TINY;
    const salp0 = salp1 * cbet1, calp0 = Math.hypot(calp1, salp1 * sbet1);
    let ssig1 = sbet1, csig1 = calp1 * cbet1;
    const somg1 = salp0 * sbet1, comg1 = csig1;
    let t = Math.hypot(ssig1, csig1);
    ssig1 /= t; csig1 /= t;
    const salp2 = cbet2 !== cbet1 ? salp0 / cbet2 : salp1;
    const calp2 = cbet2 !== cbet1 || Math.abs(sbet2) !== -sbet1
      ? Math.sqrt(Math.max(0, (calp1 * cbet1) ** 2 + (cbet1 < -sbet1
        ? (cbet2 - cbet1) * (cbet1 + cbet2)
        : (sbet1 - sbet2) * (sbet1 + sbet2)))) / cbet2
      : Math.abs(calp1);
    let ssig2 = sbet2, csig2 = calp2 * cbet2;
    const somg2 = salp0 * sbet2, comg2 = csig2;
    t = Math.hypot(ssig2, csig2);
    ssig2 /= t; csig2 /= t;
    const sig12 = Math.atan2(Math.max(0, csig1 * ssig2 - ssig1 * csig2), csig1 * csig2 + ssig1 * ssig2);
    const somg12 = Math.max(0, comg1 * somg2 - somg1 * comg2);
    const comg12 = comg1 * comg2 + somg1 * somg2;
    const eta = Math.atan2(somg12 * clam120 - comg12 * slam120, comg12 * clam120 + somg12 * slam120);
    const k2 = calp0 * calp0 * this.ep2;
    const eps = k2 / (2 * (1 + Math.sqrt(1 + k2)) + k2);
    const C3 = this.c3f(eps);
    const B312 = clenshaw(false, ssig2, csig2, C3) - clenshaw(false, ssig1, csig1, C3);
    const domg12 = -this.f * this.a3f(eps) * salp0 * (sig12 + B312);
    let dlam12 = NaN;
    if (diff) {
      if (calp2 === 0) dlam12 = (-2 * this.f1 * dn1) / sbet1;
      else {
        const L = this.lengths(eps, sig12, ssig1, csig1, dn1, ssig2, csig2, dn2, cbet1, cbet2, false);
        dlam12 = (L.m12b * this.f1) / (calp2 * cbet2);
      }
    }
    return { lam12: eta + domg12, salp2, calp2, sig12, ssig1, csig1, ssig2, csig2, eps, domg12, dlam12 };
  }

  /** Shortest geodesic between two points. */
  inverse(lat1: number, lon1: number, lat2: number, lon2: number): InverseResult {
    if (!(Math.abs(lat1) <= 90) || !(Math.abs(lat2) <= 90)) throw new RangeError('latitude outside [-90, 90]');
    const d = angDiff(lon1, lon2);
    let lon12 = d.s, lon12s = d.e;
    let lonsign = lon12 < 0 || Object.is(lon12, -0) ? -1 : 1;
    lon12 *= lonsign; lon12s *= lonsign;
    const lam12 = lon12 * (Math.PI / 180);
    const sl = sincosde(lon12, lon12s);
    const slam12 = sl.s, clam12 = sl.c;
    lon12s = 180 - lon12 - lon12s;

    lat1 = angRound(lat1); lat2 = angRound(lat2);
    const swapp = Math.abs(lat1) < Math.abs(lat2) ? -1 : 1;
    if (swapp < 0) { lonsign *= -1; const t = lat1; lat1 = lat2; lat2 = t; }
    const latsign = lat1 < 0 || Object.is(lat1, -0) ? 1 : -1;
    lat1 *= latsign; lat2 *= latsign;

    const beta = (lat: number): [number, number] => {
      const { s, c } = sincosd(lat);
      const sb = s * this.f1, h = Math.hypot(sb, c);
      return [sb / h, Math.max(TINY, c / h)];
    };
    const [sbet1, cbet1] = beta(lat1);
    let [sbet2, cbet2] = beta(lat2);
    if (cbet1 < -sbet1) {
      if (cbet2 === cbet1) sbet2 = sbet2 < 0 ? sbet1 : -sbet1;
    } else if (Math.abs(sbet2) === -sbet1) cbet2 = cbet1;

    const dn1 = Math.sqrt(1 + this.ep2 * sbet1 * sbet1);
    const dn2 = Math.sqrt(1 + this.ep2 * sbet2 * sbet2);
    let s12x = 0, m12x = 0, sig12 = 0, a12 = 0, iterations = 0;
    let salp1 = 0, calp1 = 0, salp2 = 0, calp2 = 0, somg12 = 2, comg12 = 0;
    let eps = 0;
    let meridian = lat1 === -90 || slam12 === 0;
    if (meridian) {
      calp1 = clam12; salp1 = slam12; calp2 = 1; salp2 = 0;
      const ssig1 = sbet1, csig1 = calp1 * cbet1, ssig2 = sbet2, csig2 = calp2 * cbet2;
      sig12 = Math.atan2(Math.max(0, csig1 * ssig2 - ssig1 * csig2) + 0, csig1 * csig2 + ssig1 * ssig2);
      const L = this.lengths(this.n, sig12, ssig1, csig1, dn1, ssig2, csig2, dn2, cbet1, cbet2, false);
      s12x = L.s12b; m12x = L.m12b;
      if (sig12 < 1 || m12x >= 0) {
        if (sig12 < 3 * TINY || (sig12 < TOL0 && (s12x < 0 || m12x < 0))) sig12 = m12x = s12x = 0;
        m12x *= this.b; s12x *= this.b;
        a12 = sig12 * (180 / Math.PI);
      } else meridian = false;
    }
    if (!meridian && sbet1 === 0 && (this.f <= 0 || lon12s >= this.f * 180)) {
      // Equatorial geodesic.
      calp1 = calp2 = 0; salp1 = salp2 = 1;
      s12x = this.a * lam12;
      sig12 = lam12 / this.f1;
      somg12 = Math.sin(sig12); comg12 = Math.cos(sig12);
      m12x = this.b * Math.sin(sig12);
      a12 = lon12 / this.f1;
    } else if (!meridian) {
      const st = this.start(sbet1, cbet1, dn1, sbet2, cbet2, dn2, lam12, slam12, clam12);
      salp1 = st.salp1; calp1 = st.calp1; sig12 = st.sig12;
      if (sig12 >= 0) {
        salp2 = st.salp2; calp2 = st.calp2;
        s12x = sig12 * this.b * st.dnm;
        m12x = st.dnm * st.dnm * this.b * Math.sin(sig12 / st.dnm);
        a12 = sig12 * (180 / Math.PI);
        const omg12 = lam12 / (this.f1 * st.dnm);
        somg12 = Math.sin(omg12); comg12 = Math.cos(omg12);
      } else {
        let salp1a = TINY, calp1a = 1, salp1b = TINY, calp1b = -1;
        let tripn = false, tripb = false, w!: Lam, v = 0;
        for (let it = 0; it < 83; it++) {
          iterations = it + 1;
          w = this.lambda(sbet1, cbet1, dn1, sbet2, cbet2, dn2, salp1, calp1, slam12, clam12, it < 20);
          v = w.lam12;
          if (tripb || !(Math.abs(v) >= (tripn ? 8 : 1) * TOL0) || it === 82) break;
          if (v > 0 && (it > 20 || calp1 / salp1 > calp1b / salp1b)) { salp1b = salp1; calp1b = calp1; }
          else if (v < 0 && (it > 20 || calp1 / salp1 < calp1a / salp1a)) { salp1a = salp1; calp1a = calp1; }
          if (it < 20 && w.dlam12 > 0) {
            const dalp1 = -v / w.dlam12;
            if (Math.abs(dalp1) < Math.PI) {
              const sd = Math.sin(dalp1), cd = Math.cos(dalp1);
              const ns = salp1 * cd + calp1 * sd;
              if (ns > 0) {
                calp1 = calp1 * cd - salp1 * sd; salp1 = ns;
                const t = Math.hypot(salp1, calp1);
                salp1 /= t; calp1 /= t;
                tripn = Math.abs(v) <= 16 * TOL0;
                continue;
              }
            }
          }
          salp1 = (salp1a + salp1b) / 2; calp1 = (calp1a + calp1b) / 2;
          const t = Math.hypot(salp1, calp1);
          salp1 /= t; calp1 /= t;
          tripn = false;
          tripb = Math.abs(salp1a - salp1) + (calp1a - calp1) < TOLB ||
            Math.abs(salp1 - salp1b) + (calp1 - calp1b) < TOLB;
        }
        salp2 = w.salp2; calp2 = w.calp2; sig12 = w.sig12; eps = w.eps;
        const L = this.lengths(eps, sig12, w.ssig1, w.csig1, dn1, w.ssig2, w.csig2, dn2, cbet1, cbet2, false);
        s12x = L.s12b * this.b; m12x = L.m12b * this.b;
        a12 = sig12 * (180 / Math.PI);
        const sd = Math.sin(w.domg12), cd = Math.cos(w.domg12);
        somg12 = slam12 * cd - clam12 * sd; comg12 = clam12 * cd + slam12 * sd;
      }
    }

    // Area between the geodesic and the equator.
    const salp0 = salp1 * cbet1, calp0 = Math.hypot(calp1, salp1 * sbet1);
    let S12 = 0;
    if (calp0 !== 0 && salp0 !== 0) {
      let ssig1 = sbet1, csig1 = calp1 * cbet1, ssig2 = sbet2, csig2 = calp2 * cbet2;
      const k2 = calp0 * calp0 * this.ep2;
      const e = k2 / (2 * (1 + Math.sqrt(1 + k2)) + k2);
      const A4 = this.a * this.a * calp0 * salp0 * this.e2;
      let t = Math.hypot(ssig1, csig1); ssig1 /= t; csig1 /= t;
      t = Math.hypot(ssig2, csig2); ssig2 /= t; csig2 /= t;
      const C4 = this.c4f(e);
      S12 = A4 * (clenshaw(true, ssig2, csig2, C4) - clenshaw(true, ssig1, csig1, C4));
    }
    if (!meridian && somg12 === 2) { somg12 = slam12; comg12 = clam12; }
    let alp12: number;
    if (!meridian && comg12 > -0.7071 && sbet2 - sbet1 < 1.75) {
      const domg12 = 1 + comg12, dbet1 = 1 + cbet1, dbet2 = 1 + cbet2;
      alp12 = 2 * Math.atan2(somg12 * (sbet1 * dbet2 + sbet2 * dbet1), domg12 * (sbet1 * sbet2 + dbet1 * dbet2));
    } else {
      let salp12 = salp2 * calp1 - calp2 * salp1, calp12 = calp2 * calp1 + salp2 * salp1;
      if (salp12 === 0 && calp12 < 0) { salp12 = TINY * calp1; calp12 = -1; }
      alp12 = Math.atan2(salp12, calp12);
    }
    S12 += this.c2 * alp12;
    S12 *= swapp * lonsign * latsign;

    if (swapp < 0) {
      let t = salp1; salp1 = salp2; salp2 = t;
      t = calp1; calp1 = calp2; calp2 = t;
    }
    salp1 *= swapp * lonsign; calp1 *= swapp * latsign;
    salp2 *= swapp * lonsign; calp2 *= swapp * latsign;
    return {
      s12: s12x + 0, m12: m12x + 0, a12, S12: S12 + 0, iterations,
      azi1: atan2d(salp1, calp1), azi2: atan2d(salp2, calp2),
    };
  }

  /**
   * Area (positive counter-clockwise) and perimeter of a polygon whose edges are geodesics.
   * Rings that wind round a pole are handled by counting prime-meridian crossings.
   */
  polygon(ring: readonly (readonly [number, number])[]): { area: number; perimeter: number } {
    let n = ring.length;
    if (n > 1 && ring[0]![0] === ring[n - 1]![0] && ring[0]![1] === ring[n - 1]![1]) n--;
    if (n < 2) return { area: 0, perimeter: 0 };
    let s = 0, se = 0, per = 0, crossings = 0;
    for (let i = 0; i < n; i++) {
      const [lon1, lat1] = ring[i]!, [lon2, lat2] = ring[(i + 1) % n]!;
      const r = this.inverse(lat1, lon1, lat2, lon2);
      per += r.s12;
      const y = r.S12 - se, t = s + y;
      se = t - s - y; s = t;
      crossings += transit(lon1, lon2);
    }
    const total = this.ellipsoid.area;
    let area = s % total;
    if (crossings & 1) area += (area < 0 ? 1 : -1) * (total / 2);
    area = -area;
    if (area > total / 2) area -= total;
    else if (area <= -total / 2) area += total;
    return { area: area + 0, perimeter: per };
  }
}

/** +1/-1 when the short way from lon1 to lon2 crosses the prime meridian eastward/westward. */
function transit(lon1: number, lon2: number): number {
  const d = angDiff(lon1, lon2).s;
  const a = wrapDeg(lon1), b = wrapDeg(lon2);
  return d > 0 && ((a < 0 && b >= 0) || (a > 0 && b === 0)) ? 1 : d < 0 && a >= 0 && b < 0 ? -1 : 0;
}


