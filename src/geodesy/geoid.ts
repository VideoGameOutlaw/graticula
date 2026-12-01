import { normLon } from '../core/math.js';

/**
 * A regular latitude/longitude grid of geoid heights with bicubic (Catmull-Rom) interpolation.
 * Columns wrap in longitude; rows beyond a pole continue on the opposite meridian.
 */
export class GeoidGrid {
  constructor(readonly rows: number, readonly cols: number, readonly values: Float64Array) {
    if (rows < 3 || cols < 4 || cols % 2 !== 0) throw new RangeError('grid needs 3+ rows and an even 4+ columns');
    if (values.length !== rows * cols) throw new RangeError('value count does not match the grid size');
  }

  /** Sample a function of (lat, lon) in degrees; rows run from 90 to -90. */
  static from(rows: number, cols: number, f: (lat: number, lon: number) => number): GeoidGrid {
    const v = new Float64Array(rows * cols);
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) v[r * cols + c] = f(90 - (180 * r) / (rows - 1), -180 + (360 * c) / cols);
    }
    return new GeoidGrid(rows, cols, v);
  }

  /** A smooth invented geoid: a few low-degree zonal and tesseral terms, about +/-60 m. */
  static synthetic(): GeoidGrid {
    return GeoidGrid.from(181, 360, (lat, lon) => {
      const s = Math.sin(lat * Math.PI / 180), c = Math.cos(lat * Math.PI / 180), l = lon * Math.PI / 180;
      return 18 * c * c * Math.cos(2 * l + 0.4) + 22 * c * c * c * Math.sin(3 * l - 1) * s * 2 +
        14 * (5 * s * s * s - 3 * s) / 2 + 9 * c ** 4 * Math.cos(4 * l);
    });
  }

  private at(r: number, c: number): number {
    if (r < 0) { r = -r; c += this.cols / 2; }
    else if (r > this.rows - 1) { r = 2 * (this.rows - 1) - r; c += this.cols / 2; }
    return this.values[r * this.cols + (((c % this.cols) + this.cols) % this.cols)]!;
  }

  height(lat: number, lon: number): number {
    const y = ((90 - lat) / 180) * (this.rows - 1);
    const x = ((normLon(lon) + 180) / 360) * this.cols;
    const r = Math.min(Math.floor(y), this.rows - 2), c = Math.floor(x);
    const wy = cubic(y - r), wx = cubic(x - c);
    let sum = 0;
    for (let j = 0; j < 4; j++) {
      for (let i = 0; i < 4; i++) sum += wy[j]! * wx[i]! * this.at(r + j - 1, c + i - 1);
    }
    return sum;
  }

  toOrthometric(lat: number, lon: number, h: number): number { return h - this.height(lat, lon); }
  toEllipsoidal(lat: number, lon: number, H: number): number { return H + this.height(lat, lon); }
}

function cubic(t: number): [number, number, number, number] {
  const t2 = t * t, t3 = t2 * t;
  return [(-t3 + 2 * t2 - t) / 2, (3 * t3 - 5 * t2 + 2) / 2, (-3 * t3 + 4 * t2 + t) / 2, (t3 - t2) / 2];
}
