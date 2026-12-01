/** A biaxial ellipsoid of revolution. f > 0 is oblate, f < 0 prolate, f = 0 a sphere. */
export class Ellipsoid {
  readonly b: number;
  readonly e2: number;
  readonly ep2: number;
  readonly n: number;
  /** sqrt(|e2|) with the sign of e2. */
  readonly es: number;

  constructor(readonly a: number, readonly f: number) {
    if (!(a > 0) || !Number.isFinite(a)) throw new RangeError('equatorial radius must be positive');
    if (!(f < 1) || !Number.isFinite(f)) throw new RangeError('flattening must be below 1');
    this.b = a * (1 - f);
    this.e2 = f * (2 - f);
    this.ep2 = this.e2 / ((1 - f) * (1 - f));
    this.n = f / (2 - f);
    this.es = Math.sign(this.e2) * Math.sqrt(Math.abs(this.e2));
  }

  /** Prime vertical radius of curvature at sin(lat). */
  nu(sinLat: number): number { return this.a / Math.sqrt(1 - this.e2 * sinLat * sinLat); }
  /** Meridional radius of curvature at sin(lat). */
  rho(sinLat: number): number {
    const w = 1 - this.e2 * sinLat * sinLat;
    return (this.a * (1 - this.e2)) / (w * Math.sqrt(w));
  }
  /** Surface area in square metres. */
  get area(): number {
    const { a, b, e2 } = this;
    const q = e2 === 0 ? 1
      : e2 > 0 ? Math.atanh(Math.sqrt(e2)) / Math.sqrt(e2)
        : Math.atan(Math.sqrt(-e2)) / Math.sqrt(-e2);
    return 2 * Math.PI * (a * a + b * b * q);
  }
}

export const WGS84 = new Ellipsoid(6378137, 1 / 298.257223563);
export const GRS80 = new Ellipsoid(6378137, 1 / 298.257222101);
export const BESSEL_1841 = new Ellipsoid(6377397.155, 1 / 299.1528128);
export const CLARKE_1866 = new Ellipsoid(6378206.4, 1 / 294.978698213898);
export const AIRY_1830 = new Ellipsoid(6377563.396, 1 / 299.3249646);
export const SPHERE = new Ellipsoid(6371008.7714, 0);
