import type { Ellipsoid } from '../geodesy/ellipsoid.js';

export type XY = [number, number];
export type Property = 'conformal' | 'equal-area' | 'equidistant' | 'compromise' | 'perspective';

/** How the sphere has to be cut before drawing with this projection. */
export type Cut =
  | { kind: 'rect'; lat0: number; lat1: number; lon?: number }
  | { kind: 'cap'; radius: number }
  | { kind: 'lobes'; lobes: readonly Lobe[] }
  | { kind: 'faces' };

/** A lobe of an interrupted map: a lon/lat rectangle with its own central meridian (degrees). */
export interface Lobe { lon0: number; west: number; east: number; south: number; north: number }

export interface Params {
  lon0?: number; lat0?: number; lat1?: number; lat2?: number; k0?: number; ellipsoid?: Ellipsoid;
}

export interface Projection {
  readonly id: string;
  readonly property: Property;
  readonly ellipsoid: Ellipsoid;
  readonly lon0: number;
  readonly cut: Cut;
  /** Degrees to metres. Points outside the domain give NaN. */
  forward(lon: number, lat: number): XY;
  /** Metres to degrees, or null outside the image. */
  inverse(x: number, y: number): XY | null;
}

/** Raw projection in radians about the central meridian, in units of the equatorial radius. */
export interface Raw {
  property: Property;
  cut: Cut;
  fwd(lam: number, phi: number): XY;
  inv(x: number, y: number): XY | null;
}
