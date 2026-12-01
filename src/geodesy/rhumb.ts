import { DEG, RAD, angDiff, taupf, tauf, wrapDeg } from '../core/math.js';
import { latitudeFromMeridian, meridianDistance } from './auxlat.js';
import { Ellipsoid, WGS84 } from './ellipsoid.js';

const GL_X = [0.1488743389816312, 0.4333953941292472, 0.6794095682990244, 0.8650633666889845, 0.9739065285171717];
const GL_W = [0.2955242247147529, 0.2692667193099964, 0.2190863625159820, 0.1494513491505806, 0.0666713443086881];

function gauss(f: (x: number) => number, a: number, b: number): number {
  const m = (a + b) / 2, h = (b - a) / 2;
  let s = 0;
  for (let i = 0; i < 5; i++) s += GL_W[i]! * (f(m + h * GL_X[i]!) + f(m - h * GL_X[i]!));
  return s * h;
}

/** Rhumb lines (constant bearing) on an ellipsoid. */
export class Rhumb {
  constructor(readonly e: Ellipsoid = WGS84) {}

  private psi(phi: number): number { return Math.asinh(taupf(Math.tan(phi), this.e.es)); }

  /** Change of meridian distance per change of isometric latitude, stable for nearly equal latitudes. */
  private ratio(p1: number, p2: number): number {
    const { e } = this;
    const c = (p: number): number => e.nu(Math.sin(p)) * Math.cos(p);
    const d = Math.abs(p2 - p1);
    if (d === 0) return c(p1);
    if (d < 0.1 * (Math.PI / 2 - Math.max(Math.abs(p1), Math.abs(p2)))) {
      return gauss(p => e.rho(Math.sin(p)), p1, p2) / gauss(p => e.rho(Math.sin(p)) / c(p), p1, p2);
    }
    return (meridianDistance(e, p2) - meridianDistance(e, p1)) / (this.psi(p2) - this.psi(p1));
  }

  inverse(lat1: number, lon1: number, lat2: number, lon2: number): { s12: number; azi12: number } {
    const p1 = lat1 * DEG, p2 = lat2 * DEG;
    const lam = angDiff(lon1, lon2).s * DEG;
    const dm = meridianDistance(this.e, p2) - meridianDistance(this.e, p1);
    const q = this.ratio(p1, p2);
    const ew = q * lam;
    return { s12: Math.hypot(dm, ew), azi12: Math.atan2(ew, dm) * RAD };
  }

  /** Destination; null when the course runs past a pole. */
  direct(lat1: number, lon1: number, azi12: number, s12: number): { lat2: number; lon2: number } | null {
    const a = azi12 * DEG, p1 = lat1 * DEG;
    const m1 = meridianDistance(this.e, p1);
    const m2 = m1 + s12 * Math.cos(a);
    const quarter = meridianDistance(this.e, Math.PI / 2);
    if (Math.abs(m2) > quarter * (1 + 1e-15)) return null;
    const p2 = latitudeFromMeridian(this.e, m2);
    const ew = s12 * Math.sin(a);
    const lam = ew === 0 ? 0 : ew / this.ratio(p1, p2);
    return { lat2: p2 * RAD, lon2: wrapDeg(lon1 + lam * RAD) };
  }

  /** Points along the rhumb line, as [lon, lat] with continuous longitude. */
  sample(lat1: number, lon1: number, lat2: number, lon2: number, segments: number): [number, number][] {
    const q1 = this.psi(lat1 * DEG), q2 = this.psi(lat2 * DEG);
    const dl = angDiff(lon1, lon2).s;
    const out: [number, number][] = [];
    for (let i = 0; i <= segments; i++) {
      const t = i / segments;
      const lat = Math.abs(q2 - q1) < 1e-9 ? lat1 + (lat2 - lat1) * t
        : Math.atan(tauf(Math.sinh(q1 + (q2 - q1) * t), this.e.es)) * RAD;
      out.push([lon1 + dl * t, lat]);
    }
    return out;
  }
}
