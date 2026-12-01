import { DEG, RAD, angDiff, wrapDeg } from '../core/math.js';
import { Ellipsoid, SPHERE } from '../geodesy/ellipsoid.js';
import * as az from './azimuthal.js';
import * as con from './conic.js';
import * as cyl from './cylindrical.js';
import * as int from './interrupted.js';
import { icosahedral } from './polyhedral.js';
import type { Cut, Params, Projection, Property, Raw, XY } from './types.js';
import * as w from './world.js';

interface Entry { id: string; name: string; ellipsoidal: boolean; make: (p: Params) => Raw; defaults?: Params }

const E = (id: string, name: string, ellipsoidal: boolean, make: (p: Params) => Raw, defaults?: Params): Entry =>
  (defaults ? { id, name, ellipsoidal, make, defaults } : { id, name, ellipsoidal, make });

const TABLE: readonly Entry[] = [
  E('equirectangular', 'Equirectangular', true, cyl.equirectangular),
  E('mercator', 'Mercator', true, cyl.mercator),
  E('transverse-mercator', 'Transverse Mercator', true, cyl.transverseMercator),
  E('oblique-mercator', 'Oblique Mercator', false, cyl.obliqueMercator),
  E('cylindrical-equal-area', 'Cylindrical equal-area', true, cyl.cylindricalEqualArea, { lat1: 30 }),
  E('miller', 'Miller cylindrical', false, cyl.miller),
  E('gall', 'Gall stereographic', false, cyl.gallStereographic),
  E('lcc', 'Lambert conformal conic', true, con.lambertConformalConic),
  E('albers', 'Albers equal-area conic', true, con.albers),
  E('equidistant-conic', 'Equidistant conic', true, con.equidistantConic),
  E('bonne', 'Bonne', true, con.bonne),
  E('werner', 'Werner', true, con.bonne, { lat1: 90 }),
  E('laea', 'Lambert azimuthal equal-area', true, az.lambertAzimuthal),
  E('azimuthal-equidistant', 'Azimuthal equidistant', true, az.azimuthalEquidistant),
  E('stereographic', 'Stereographic', true, az.stereographic),
  E('gnomonic', 'Gnomonic', false, az.gnomonic),
  E('orthographic', 'Orthographic', false, az.orthographic),
  E('near-side', 'Near-side perspective', false, az.nearSidePerspective),
  E('sinusoidal', 'Sinusoidal', false, w.sinusoidal),
  E('mollweide', 'Mollweide', false, w.mollweide),
  E('hammer', 'Hammer', false, w.hammer),
  E('aitoff', 'Aitoff', false, w.aitoff),
  E('eckert4', 'Eckert IV', false, w.eckert4),
  E('eckert6', 'Eckert VI', false, w.eckert6),
  E('robinson', 'Robinson', false, w.robinson),
  E('winkel-tripel', 'Winkel tripel', false, w.winkelTripel),
  E('kavrayskiy7', 'Kavrayskiy VII', false, w.kavrayskiy7),
  E('equal-earth', 'Equal Earth', false, w.equalEarth),
  E('quartic-authalic', 'Quartic authalic', false, w.quarticAuthalic),
  E('van-der-grinten', 'Van der Grinten', false, w.vanDerGrinten),
  E('lagrange', 'Lagrange', false, w.lagrange),
  E('goode', 'Goode homolosine', false, int.goodeHomolosine),
  E('interrupted-sinusoidal', 'Interrupted sinusoidal', false, int.interruptedSinusoidal),
  E('interrupted-mollweide', 'Interrupted Mollweide', false, int.interruptedMollweide),
  E('icosahedral', 'Icosahedral net', false, icosahedral),
];

export const PROJECTIONS: readonly { id: string; name: string; ellipsoidal: boolean }[] = TABLE;

class Wrapped implements Projection {
  readonly property: Property;
  readonly cut: Cut;
  constructor(readonly id: string, readonly ellipsoid: Ellipsoid, readonly lon0: number, private readonly raw: Raw) {
    this.property = raw.property;
    this.cut = raw.cut;
  }

  forward(lon: number, lat: number): XY {
    if (!(Math.abs(lat) <= 90)) return [NaN, NaN];
    const r = this.raw.fwd(angDiff(this.lon0, lon).s * DEG, lat * DEG), a = this.ellipsoid.a;
    return [r[0] * a, r[1] * a];
  }

  inverse(x: number, y: number): XY | null {
    const a = this.ellipsoid.a, r = this.raw.inv(x / a, y / a);
    if (!r || !Number.isFinite(r[0]) || !Number.isFinite(r[1])) return null;
    return [wrapDeg(this.lon0 + r[0] * RAD), r[1] * RAD];
  }
}

/** Build a projection by id. Spherical projections always use the mean-radius sphere unless one is given. */
export function projection(id: string, params: Params = {}): Projection {
  const e = TABLE.find(t => t.id === id);
  if (!e) throw new RangeError(`unknown projection: ${id}`);
  const p: Params = { ...e.defaults, ...params };
  const ell = p.ellipsoid ?? SPHERE;
  if (!e.ellipsoidal && ell.f !== 0) throw new RangeError(`${id} is defined on the sphere only`);
  return new Wrapped(id, ell, p.lon0 ?? 0, e.make({ ...p, ellipsoid: ell }));
}
