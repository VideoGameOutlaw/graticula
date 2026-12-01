import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { angDiff, taupf } from '../src/core/math.js';
import { Rng } from '../src/core/rng.js';
import { Topocentric, datumShift, fromGeocentric, helmertForward, helmertInverse, toGeocentric } from '../src/geodesy/cartesian.js';
import { BESSEL_1841, Ellipsoid, WGS84 } from '../src/geodesy/ellipsoid.js';
import { Geodesic } from '../src/geodesy/geodesic.js';
import { GeoidGrid } from '../src/geodesy/geoid.js';
import { Rhumb } from '../src/geodesy/rhumb.js';
import { fromMgrs, fromUtmUps, standardZone, toMgrs, toUtmUps } from '../src/geodesy/utm.js';
import { TransverseMercator } from '../src/proj/tmerc.js';
import { projection } from '../src/proj/registry.js';

type Row = (number | string)[];
const V = JSON.parse(readFileSync(new URL('../../oracle/vectors.json', import.meta.url), 'utf8')) as Record<string, Row[]>;
const rows = (k: string): number[][] => V[k]!.map(r => r.map(Number));
const DEG = Math.PI / 180;

/** Residual of a decimal string minus a double, in degrees. */
function diff(s: string, v: number): number { return angDiff(Number(s), v).s; }

test('direct geodesics match the 34-digit 3-D integration to 20 nm, over five ellipsoids', () => {
  let worst = 0;
  for (const r of V['geodesic']!) {
    const [a, f, lat, azi, s] = r.slice(0, 5).map(Number) as [number, number, number, number, number];
    const g = new Geodesic(new Ellipsoid(a, f)), p = g.direct(lat, 0, azi, s);
    const dn = diff(String(r[5]), p.lat2) * DEG * a, de = diff(String(r[6]), p.lon2) * DEG * a * Math.cos(p.lat2 * DEG);
    const da = diff(String(r[7]), p.azi2) * DEG * Math.abs(Math.cos(p.lat2 * DEG)) * a;
    worst = Math.max(worst, Math.hypot(dn, de), Math.abs(f) < 0.005 ? Math.abs(da) : 0);
  }
  assert.ok(worst < 2e-8, `worst ${worst} m`);
});

test('inverse geodesics recover the oracle distances, including almost antipodal ones', () => {
  let worst = 0, far = 0;
  for (const r of V['geodesic']!) {
    const [a, f, lat, azi, s] = r.slice(0, 5).map(Number) as [number, number, number, number, number];
    const g = new Geodesic(new Ellipsoid(a, f)), p = g.direct(lat, 0, azi, s);
    const q = g.inverse(lat, 0, Number(r[5]), Number(r[6]));
    // Beyond the conjugate point a geodesic is no longer shortest; the inverse must never be longer.
    if (p.m12 > 0 && p.a12 < 179 && Math.abs(angDiff(0, p.lon2).s) < 175) worst = Math.max(worst, Math.abs(q.s12 - s));
    else { assert.ok(q.s12 <= s + 2e-8); far++; }
  }
  assert.ok(worst < 2e-8, `worst ${worst} m`);
  assert.ok(far > 5);
});

test('antipodal and degenerate inverse problems', () => {
  const g = new Geodesic();
  // The shortest path between opposite equatorial points runs over a pole: two quarter meridians.
  const q = g.inverse(0, 0, 0, 180);
  assert.ok(Math.abs(q.s12 - 20003931.458625447) < 1e-8, String(q.s12));
  assert.equal(Math.abs(q.azi1) % 180, 0);
  assert.equal(g.inverse(30, 50, 30, 50).s12, 0);
  assert.equal(g.inverse(90, 10, 90, -60).s12, 0);
  const eq = g.inverse(0, 0, 0, 179);
  assert.ok(Math.abs(eq.s12 - WGS84.a * 179 * DEG) < 1e-8 && eq.azi1 === 90);
  const r = new Rng(3);
  let maxIter = 0;
  for (let i = 0; i < 20000; i++) {
    const lat = r.range(-90, 90), dl = r.normal() * 10 ** r.range(-9, 0.5), dn = r.normal() * 10 ** r.range(-9, 0.5);
    const lat2 = Math.max(-90, Math.min(90, -lat + dl)), lon2 = 180 + dn;
    const s = g.inverse(lat, 0, lat2, lon2), back = g.direct(lat, 0, s.azi1, s.s12);
    maxIter = Math.max(maxIter, s.iterations);
    const miss = Math.hypot((back.lat2 - lat2) * DEG, angDiff(back.lon2, lon2).s * DEG * Math.cos(lat2 * DEG)) * WGS84.a;
    assert.ok(miss < 3e-8, `${lat} ${lat2} ${lon2}: ${miss}`);
    assert.ok(s.m12 >= -1e-3, 'shortest geodesics have no conjugate point inside');
    assert.ok(s.s12 <= 20003931.4586255);
    const sym = g.inverse(lat2, lon2, lat, 0);
    assert.ok(Math.abs(sym.s12 - s.s12) < 2e-8);
  }
  assert.ok(maxIter < 30, `Newton iterations ${maxIter}`);
});

test('geodesic area matches quadrature, and polygons have known areas', () => {
  const g = new Geodesic();
  for (const [lat, azi, s, want] of rows('area') as [number, number, number, number][]) {
    const d = g.direct(lat, 0, azi, s);
    assert.ok(Math.abs(d.S12 - want) < 2.5, `${d.S12 - want} m2`);
  }
  assert.ok(Math.abs(g.polygon([[0, 0], [90, 0], [0, 90]]).area - WGS84.area / 8) < 0.1);
  assert.ok(Math.abs(g.polygon([[0, 0], [120, 0], [-120, 0]]).area - WGS84.area / 2) < 0.2);
  // A one-degree cell against the closed-form zone area is bounded by parallels, so compare with a fine polygon.
  const ring: [number, number][] = [];
  for (let i = 0; i < 4000; i++) ring.push([-180 + (360 * i) / 4000, 60]);
  const e2 = WGS84.e2, e = Math.sqrt(e2), x = Math.sin(60 * DEG), z = (t: number): number => (WGS84.b ** 2 / 2) * (t / (1 - e2 * t * t) + Math.atanh(e * t) / e);
  const cap = 2 * Math.PI * (z(1) - z(x));
  assert.ok(Math.abs(g.polygon(ring).area / cap - 1) < 2e-6);
  const p = new Rng(4);
  for (let i = 0; i < 300; i++) {
    const q = [0, 1, 2, 3].map(k => [k * 20 + p.range(-8, 8) + 160, (k === 1 || k === 2 ? -1 : 1) * p.range(5, 60)] as [number, number]);
    const a = g.polygon(q).area, rev = g.polygon([...q].reverse()).area;
    assert.ok(Math.abs(a + rev) < 0.01 || Math.abs(Math.abs(a + rev) - WGS84.area) < 0.1);
  }
});

test('rhumb lines match quadrature and round trip', () => {
  const rh = new Rhumb();
  let worst = 0;
  for (const [la1, lo, la2, s, az] of rows('rhumb') as [number, number, number, number, number][]) {
    const q = rh.inverse(la1, 0, la2, lo);
    worst = Math.max(worst, Math.abs(q.s12 - s));
    assert.ok(Math.abs(angDiff(q.azi12, az).s) * DEG * s < 1e-6);
    const d = rh.direct(la1, 0, q.azi12, q.s12)!;
    assert.ok(Math.abs(d.lat2 - la2) < 1e-12 && Math.abs(angDiff(d.lon2, lo).s) < 1e-11);
  }
  assert.ok(worst < 5e-8, `worst ${worst}`);
  assert.equal(rh.direct(80, 0, 0, 2e6), null);
  for (const p of rh.sample(10, 20, 50, 100, 9).slice(1, -1)) {
    assert.ok(Math.abs(rh.inverse(10, 20, p[1], p[0]).azi12 - rh.inverse(10, 20, 50, 100).azi12) < 1e-11);
  }
});

test('transverse Mercator matches the contour integral to 30 nm within 40 degrees of the meridian', () => {
  const tm = new TransverseMercator(WGS84);
  let worst = 0;
  for (const [lat, dl, x, y] of rows('tmerc') as [number, number, number, number][]) {
    const p = tm.forward(0, lat, dl), b = tm.reverse(0, x, y);
    worst = Math.max(worst, Math.hypot(p.x - x, p.y - y), Math.hypot((b.lat - lat) * DEG, (b.lon - dl) * DEG * Math.cos(lat * DEG)) * WGS84.a);
  }
  assert.ok(worst < 3e-8, `worst ${worst}`);
});

test('transverse Mercator convergence and scale agree with numerical derivatives', () => {
  const tm = new TransverseMercator(WGS84), r = new Rng(5), h = 2e-4;
  for (let i = 0; i < 400; i++) {
    const lat = r.range(-85, 85), lon = r.range(-45, 45), p = tm.forward(0, lat, lon);
    const at = (d: number): [number, number] => { const a = tm.forward(0, lat + d, lon), b = tm.forward(0, lat - d, lon); return [(a.x - b.x) / (2 * d), (a.y - b.y) / (2 * d)]; };
    const u = at(h), v = at(h / 2), dx = (4 * v[0] - u[0]) / 3, dy = (4 * v[1] - u[1]) / 3;
    const k = Math.hypot(dx, dy) / (DEG * WGS84.rho(Math.sin(lat * DEG)));
    assert.ok(Math.abs(k / p.k - 1) < 1e-9, `${lat} ${lon} ${k} ${p.k}`);
    assert.ok(Math.abs(angDiff(-Math.atan2(dx, dy) / DEG, p.gamma).s) < 1e-7);
    const b = tm.reverse(0, p.x, p.y);
    assert.ok(Math.abs(b.gamma - p.gamma) < 1e-9 && Math.abs(b.k - p.k) < 1e-11);
  }
});

test('ellipsoidal conics and conformal latitude match quadrature', () => {
  const par = { ellipsoid: WGS84, lat0: 40, lat1: 25, lat2: 55 };
  for (const id of ['lcc', 'albers']) {
    const p = projection(id, par);
    for (const [lat, lon, x, y] of rows(id) as [number, number, number, number][]) {
      const q = p.forward(lon, lat);
      assert.ok(Math.hypot(q[0] - x, q[1] - y) < 1e-7, `${id} ${lat} ${lon}: ${q[0] - x} ${q[1] - y}`);
    }
  }
  for (const [lat, chi] of rows('conformal') as [number, number][]) {
    assert.ok(Math.abs(Math.atan(taupf(Math.tan(lat * DEG), WGS84.es)) / DEG - chi) < 1e-12);
  }
});

test('UTM, UPS and MGRS: published values, round trips, zones', () => {
  const p = toUtmUps(33.3, 44.4);
  assert.equal(p.zone, 38);
  assert.ok(Math.abs(p.x - 444140.54) < 0.006 && Math.abs(p.y - 3684706.36) < 0.006);
  assert.equal(toMgrs(33.3, 44.4), '38SMB4414084706');
  assert.equal(standardZone(60, 5), 32); assert.equal(standardZone(75, 20), 33); assert.equal(standardZone(75, 22), 35);
  assert.equal(standardZone(-81, 0), 0); assert.equal(standardZone(0, 180), 1);
  const r = new Rng(6), g = new Geodesic();
  for (let i = 0; i < 4000; i++) {
    const lat = r.range(-90, 90), lon = r.range(-180, 180), u = toUtmUps(lat, lon), b = fromUtmUps(u.zone, u.north, u.x, u.y);
    assert.ok(g.inverse(lat, lon, b.lat, b.lon).s12 < 2e-8);
    const d = r.int(2, 5), m = fromMgrs(toMgrs(lat, lon, d));
    assert.ok(g.inverse(lat, lon, m.lat, m.lon).s12 <= (m.precision * Math.SQRT1_2) * 1.01 + 1e-6, `${lat} ${lon} ${toMgrs(lat, lon, d)}`);
  }
  for (const bad of ['', '38S', '99SMB12', '38IMB12', '38SMB123', 'AAA0000']) assert.throws(() => fromMgrs(bad), SyntaxError);
});

test('geocentric, topocentric, datum shifts and the geoid grid invert each other', () => {
  const r = new Rng(7);
  for (let i = 0; i < 4000; i++) {
    const lat = r.range(-90, 90), lon = r.range(-180, 180), h = r.pick([0, r.range(-11000, 9000), r.range(0, 4e7), r.range(-3e6, 0)]);
    const x = toGeocentric(lat, lon, h), b = fromGeocentric(...x), y = toGeocentric(b.lat, b.lon, b.h);
    assert.ok(Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]) < 3e-8 * Math.max(1, Math.abs(h) / 1e7), `${lat} ${h}`);
    assert.ok(Math.abs(b.h - h) < 3e-8 * Math.max(1, Math.abs(h) / 1e7));
  }
  assert.deepEqual(toGeocentric(0, 0, 0), [6378137, 0, 0]);
  const t = new Topocentric(50, 8, 100), up = t.forward(50, 8, 350);
  assert.ok(Math.hypot(up[0], up[1], up[2] - 250) < 1e-8);
  const n = t.forward(50.001, 8, 100);
  assert.ok(n[1] > 111 && n[1] < 111.3 && Math.abs(n[0]) < 1e-9);
  const back = t.inverse(...t.forward(51, 9, 4000));
  assert.ok(Math.abs(back.lat - 51) < 1e-13 && Math.abs(back.h - 4000) < 1e-8);
  const h = { tx: 598.1, ty: 73.7, tz: 418.2, rx: 0.202, ry: 0.045, rz: -2.455, ppm: 6.7 };
  const v = toGeocentric(52, 13, 40, BESSEL_1841), w = helmertInverse(h, helmertForward(h, v));
  assert.ok(Math.hypot(v[0] - w[0], v[1] - w[1], v[2] - w[2]) < 5e-9);
  const s = datumShift(52, 13, 40, BESSEL_1841, WGS84, h), m = new Geodesic().inverse(52, 13, s.lat, s.lon).s12;
  assert.ok(m > 100 && m < 250, `${m}`);
  const geo = GeoidGrid.synthetic();
  // Bicubic interpolation is exact on nodes and close between them.
  assert.ok(Math.abs(geo.height(40.5, -60.5) - (geo.height(40, -60.5) + geo.height(41, -60.5)) / 2) < 0.02);
  assert.ok(Math.abs(geo.height(12, 180) - geo.height(12, -180)) < 1e-12);
  assert.ok(Math.abs(geo.height(90, 10) - geo.height(90, 100)) < 1e-9);
  assert.equal(geo.toEllipsoidal(1, 2, geo.toOrthometric(1, 2, 100)), 100);
});

test('exactly antipodal points at every latitude, on spheres and both kinds of spheroid', () => {
  for (const f of [0, -1 / 150, 1 / 298.257223563, 1 / 50]) {
    const g = new Geodesic(new Ellipsoid(6378137, f));
    for (let lat = -90; lat <= 90; lat += 0.5) for (const dl of [180, 179.9999999, 179.9]) {
      const r = g.inverse(lat, 0, -lat, dl), p = g.direct(lat, 0, r.azi1, r.s12);
      assert.ok(r.s12 > 1.98e7 && r.s12 < 2.013e7, `f=${f} lat=${lat}: ${r.s12}`);
      const dlon = ((p.lon2 - dl + 540) % 360) - 180;
      assert.ok(Math.hypot(p.lat2 + lat, dlon * Math.cos(lat * Math.PI / 180)) < 1e-9, `f=${f} lat=${lat}: ${p.lat2}, ${p.lon2}`);
    }
  }
});
