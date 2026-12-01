import { Ellipsoid } from './ellipsoid.js';

/** Krueger series coefficients, sixth order in the third flattening n. */
export function kruegerAlpha(n: number): number[] {
  const n2 = n * n, n3 = n2 * n, n4 = n3 * n, n5 = n4 * n, n6 = n5 * n;
  return [0,
    n / 2 - (2 / 3) * n2 + (5 / 16) * n3 + (41 / 180) * n4 - (127 / 288) * n5 + (7891 / 37800) * n6,
    (13 / 48) * n2 - (3 / 5) * n3 + (557 / 1440) * n4 + (281 / 630) * n5 - (1983433 / 1935360) * n6,
    (61 / 240) * n3 - (103 / 140) * n4 + (15061 / 26880) * n5 + (167603 / 181440) * n6,
    (49561 / 161280) * n4 - (179 / 168) * n5 + (6601661 / 7257600) * n6,
    (34729 / 80640) * n5 - (3418889 / 1995840) * n6,
    (212378941 / 319334400) * n6];
}

export function kruegerBeta(n: number): number[] {
  const n2 = n * n, n3 = n2 * n, n4 = n3 * n, n5 = n4 * n, n6 = n5 * n;
  return [0,
    n / 2 - (2 / 3) * n2 + (37 / 96) * n3 - n4 / 360 - (81 / 512) * n5 + (96199 / 604800) * n6,
    n2 / 48 + n3 / 15 - (437 / 1440) * n4 + (46 / 105) * n5 - (1118711 / 3870720) * n6,
    (17 / 480) * n3 - (37 / 840) * n4 - (209 / 4480) * n5 + (5569 / 90720) * n6,
    (4397 / 161280) * n4 - (11 / 504) * n5 - (830251 / 7257600) * n6,
    (4583 / 161280) * n5 - (108847 / 3991680) * n6,
    (20648693 / 638668800) * n6];
}

/** Rectifying radius: quarter meridian divided by pi/2. */
export function rectifyingRadius(e: Ellipsoid): number {
  const n2 = e.n * e.n;
  return (e.a / (1 + e.n)) * (1 + n2 * (1 / 4 + n2 * (1 / 64 + n2 * (1 / 256 + (25 / 16384) * n2))));
}

/** Meridian distance from the equator, by the rectifying series in geographic latitude. */
export function meridianDistance(e: Ellipsoid, phi: number): number {
  const n = e.n, n2 = n * n, n3 = n2 * n, n4 = n3 * n, n5 = n4 * n, n6 = n5 * n;
  const c = [
    (-3 / 2) * n + (9 / 16) * n3 - (3 / 32) * n5,
    (15 / 16) * n2 - (15 / 32) * n4 + (135 / 2048) * n6,
    (-35 / 48) * n3 + (105 / 256) * n5,
    (315 / 512) * n4 - (189 / 512) * n6,
    (-693 / 1280) * n5,
    (1001 / 2048) * n6,
  ];
  let mu = phi;
  for (let k = 0; k < 6; k++) mu += c[k]! * Math.sin(2 * (k + 1) * phi);
  return rectifyingRadius(e) * mu;
}

/** Latitude at a given meridian distance (Newton on the series above). */
export function latitudeFromMeridian(e: Ellipsoid, m: number): number {
  let phi = m / rectifyingRadius(e);
  for (let i = 0; i < 8; i++) {
    const d = (meridianDistance(e, phi) - m) / e.rho(Math.sin(phi));
    phi -= d;
    if (Math.abs(d) < 1e-15) break;
  }
  return phi;
}

/** Authalic q(phi); q(pi/2) is the polar value. */
export function authalicQ(e: Ellipsoid, sinPhi: number): number {
  const { e2, es } = e;
  if (e2 === 0) return 2 * sinPhi;
  const at = es > 0 ? Math.atanh(es * sinPhi) / es : Math.atan(-es * sinPhi) / -es;
  return (1 - e2) * (sinPhi / (1 - e2 * sinPhi * sinPhi) + at);
}

/** Latitude whose authalic q is given. */
export function latitudeFromQ(e: Ellipsoid, q: number): number {
  const qp = authalicQ(e, 1);
  const r = q / qp;
  if (Math.abs(r) >= 1) return Math.sign(r) * Math.PI / 2;
  let phi = Math.asin(r);
  if (e.e2 === 0) return phi;
  for (let i = 0; i < 20; i++) {
    const s = Math.sin(phi), c = Math.cos(phi);
    if (c < 1e-12) break;
    const w = 1 - e.e2 * s * s;
    const d = (w * w * (q - authalicQ(e, s))) / (2 * (1 - e.e2) * c);
    phi += d;
    if (Math.abs(d) < 2e-16) break;
  }
  return phi;
}
