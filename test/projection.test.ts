import assert from 'node:assert/strict';
import { test } from 'node:test';
import { angDiff } from '../src/core/math.js';
import { Rng } from '../src/core/rng.js';
import { WGS84 } from '../src/geodesy/ellipsoid.js';
import { Geodesic } from '../src/geodesy/geodesic.js';
import { clipLine, clipPolygon, resample, rotateRings, type Window } from '../src/proj/clip.js';
import { distortion, tissot } from '../src/proj/numeric.js';
import { PROJECTIONS, projection } from '../src/proj/registry.js';
import { angle, pointInSphericalRing, Rotation, toVector } from '../src/geom/sphere.js';
import { pointInPolygon } from '../src/geom/algorithms.js';
import { ringArea, type Pt } from '../src/geom/types.js';

const DEG = Math.PI / 180;

test('there are at least 25 projections and each inverts its forward map', () => {
  assert.ok(PROJECTIONS.length >= 30);
  const r = new Rng(1);
  for (const d of PROJECTIONS) for (const ell of d.ellipsoidal ? [false, true] : [false]) {
    const p = projection(d.id, { lon0: 12, lat0: 37, ...(ell ? { ellipsoid: WGS84 } : {}) });
    let n = 0;
    for (let i = 0; i < 400; i++) {
      const lon = r.range(-180, 180), lat = r.range(-88, 88);
      if (p.cut.kind === 'rect' && (lat < p.cut.lat0 + 1 || lat > p.cut.lat1 - 1 || Math.abs(angDiff(12, lon).s) > (p.cut.lon ? 60 : 179.9))) continue;
      const q = p.forward(lon, lat);
      if (!Number.isFinite(q[0])) continue;
      const b = p.inverse(...q);
      assert.ok(b, `${d.id} ${ell} ${lon},${lat} has no inverse`);
      const tol = p.cut.kind === 'cap' ? 2e-8 : d.id === 'transverse-mercator' ? 1e-7 : 1e-9;
      assert.ok(angle(toVector(...b), toVector(lon, lat)) / DEG < tol, `${d.id} ${ell} ${lon},${lat} -> ${b}`);
      n++;
    }
    assert.ok(n > 60, `${d.id}: only ${n} points`);
  }
});

test('advertised properties hold: conformal, equal-area and equidistant', () => {
  const r = new Rng(2);
  for (const d of PROJECTIONS) for (const ell of d.ellipsoidal ? [false, true] : [false]) {
    const p = projection(d.id, { lon0: 0, lat0: 35, ...(ell ? { ellipsoid: WGS84 } : {}) });
    for (let i = 0; i < 120; i++) {
      const lon = r.range(-70, 70), lat = r.range(-60, 80);
      const q = p.forward(lon, lat);
      if (!Number.isFinite(q[0])) continue;
      const t = distortion(p, lon, lat);
      if (p.property === 'equal-area' && !(p.cut.kind === 'lobes' && (Math.abs(lat) < 0.1 || Math.abs(lon % 20) < 0.1))) {
        assert.ok(Math.abs(t.areal - 1) < 1e-6, `${d.id} ${lon},${lat} area ${t.areal}`);
      }
      if (p.property === 'conformal') assert.ok(t.omega < 1e-4, `${d.id} ${lon},${lat} omega ${t.omega}`);
    }
  }
  const g = new Geodesic(), ae = projection('azimuthal-equidistant', { ellipsoid: WGS84, lat0: 35, lon0: 5 });
  for (let i = 0; i < 100; i++) {
    const lon = r.range(-170, 170), lat = r.range(-80, 80), q = ae.forward(lon, lat), s = g.inverse(35, 5, lat, lon).s12;
    assert.ok(Math.abs(Math.hypot(...q) - s) < 1e-6);
  }
  assert.ok(Math.abs(distortion(projection('mercator'), 0, 60).k - 2) < 1e-9);
});

test('Tissot ellipses, convergence and great circles', () => {
  const p = projection('mercator'), e = tissot(p, 10, 60, 1000, 90), [x, y] = p.forward(10, 60);
  for (const q of e) assert.ok(Math.abs(Math.hypot(q[0] - x, q[1] - y) - 2000) < 0.01);
  const st = projection('stereographic', { lat0: 90 });
  assert.ok(Math.abs(distortion(st, 30, 70).convergence - 30) < 1e-6);
  // Great circles are straight on the gnomonic map and on each icosahedron face.
  const gn = projection('gnomonic', { lat0: 20 });
  for (const t of [0.2, 0.5, 0.9]) {
    const a: Pt = [-30, 10], b: Pt = [25, 45], u = toVector(...a), v = toVector(...b), w = angle(u, v);
    const m = [0, 1, 2].map(i => (Math.sin((1 - t) * w) * u[i]! + Math.sin(t * w) * v[i]!) / Math.sin(w));
    const pm = gn.forward(Math.atan2(m[1]!, m[0]!) / DEG, Math.asin(m[2]!) / DEG), pa = gn.forward(...a), pb = gn.forward(...b);
    const cr = (pb[0] - pa[0]) * (pm[1] - pa[1]) - (pb[1] - pa[1]) * (pm[0] - pa[0]);
    assert.ok(Math.abs(cr) / 1e13 < 1e-3);
  }
});

test('published values: Robinson pole line, Mollweide width, Winkel tripel, Goode join', () => {
  const R = 6371008.7714, at = (id: string, lon: number, lat: number): number[] => projection(id).forward(lon, lat).map(v => v / R);
  const near = (a: number, b: number, t = 1e-12): void => assert.ok(Math.abs(a - b) < t, `${a} ${b}`);
  near(at('robinson', 180, 0)[0]!, 0.8487 * Math.PI); near(at('robinson', 0, 90)[1]!, 1.3523); near(at('robinson', 180, 90)[0]!, 0.8487 * Math.PI * 0.5322);
  near(at('robinson', 90, 45)[0]!, 0.8487 * (Math.PI / 2) * 0.8962);
  near(at('mollweide', 180, 0)[0]!, 2 * Math.SQRT2); near(at('mollweide', 0, 90)[1]!, Math.SQRT2);
  near(at('winkel-tripel', 180, 0)[0]!, (Math.PI + 2) / 2); near(at('hammer', 180, 0)[0]!, 2 * Math.SQRT2);
  near(at('equal-earth', 0, 90)[1]!, 1.3173627591574, 1e-12);
  const g1 = at('goode', 10, 40.73665), g2 = at('goode', 10, 40.73667);
  assert.ok(Math.hypot(g1[0]! - g2[0]!, g1[1]! - g2[1]!) < 1e-5);
});

/** Spherical star polygon around a centre, interior on the left. */
function star(r: Rng, lon: number, lat: number, size: number): Pt[] {
  const rot = new Rotation(lon, lat), n = r.int(5, 24);
  return Array.from({ length: n }, (_, i) => {
    const a = (2 * Math.PI * i) / n, d = size * r.range(0.4, 1);
    // Points at angular distance d from the centre, counter-clockwise seen from outside.
    const la = Math.asin(Math.sin(d * DEG) * Math.sin(a)) / DEG, lo = Math.atan2(Math.sin(d * DEG) * Math.cos(a), Math.cos(d * DEG)) / DEG;
    return rot.invert(lo, la);
  });
}

test('sphere cutting agrees with exact spherical containment, over poles and the antimeridian', () => {
  const r = new Rng(3);
  for (let c = 0; c < 250; c++) {
    const lat = r.pick([90, -90, 0, r.range(-90, 90)]), lon = r.pick([180, 0, r.range(-180, 180)]);
    let ring = star(r, lon, lat, r.range(5, 80));
    const inverted = r.bool(0.25);
    if (inverted) ring = [...ring].reverse();
    const rot = new Rotation(r.range(-180, 180), r.range(-90, 90), r.range(-180, 180));
    const win: Window = r.pick([
      { lon0: 0, halfWidth: 180, south: -90, north: 90 }, { lon0: -70, halfWidth: 50, south: 0, north: 90 }, { lon0: 0, halfWidth: 180, south: -60, north: 75 },
    ]);
    const cut = clipPolygon(rotateRings([ring], rot, 0.5), win);
    for (let k = 0; k < 40; k++) {
      const x = win.lon0 + r.range(-1, 1) * win.halfWidth, y = Math.asin(r.range(Math.sin(win.south * DEG), Math.sin(win.north * DEG))) / DEG;
      const p = rot.invert(x, y);
      // Skip points within a hair of the boundary, where densification matters.
      if (ring.some((a, i) => nearArc(a, ring[(i + 1) % ring.length]!, p))) continue;
      const want = pointInSphericalRing(ring, p[0], p[1]);
      const have = cut.some(q => pointInPolygon(q, x, y) > 0);
      assert.equal(have, want, `case ${c} centre ${lon},${lat} inverted ${inverted} at ${p}`);
    }
  }
});

function nearArc(a: Pt, b: Pt, p: Pt): boolean {
  const u = toVector(...a), v = toVector(...b), q = toVector(...p), w = angle(u, v);
  for (let i = 0; i <= 60; i++) {
    const t = i / 60, s = [0, 1, 2].map(k => (Math.sin((1 - t) * w) * u[k]! + Math.sin(t * w) * v[k]!) / Math.sin(w)) as [number, number, number];
    if (angle(s, q) / DEG < Math.max(0.4, (w / DEG) / 60)) return true;
  }
  return false;
}

test('rings with holes and polar bands', () => {
  const band: Pt[][] = [[[0, 40], [90, 40], [180, 40], [-90, 40]], [[-90, 70], [180, 70], [90, 70], [0, 70]]];
  const win: Window = { lon0: 0, halfWidth: 180, south: -90, north: 90 };
  const cut = clipPolygon(band, win), inside = (x: number, y: number): boolean => cut.some(p => pointInPolygon(p, x, y) > 0);
  assert.ok(inside(10, 55)); assert.ok(!inside(10, 80)); assert.ok(!inside(10, 0)); assert.ok(inside(-170, 55));
  const total = cut.reduce((s, p) => s + p.reduce((t, q) => t + ringArea(q), 0), 0);
  assert.ok(Math.abs(total - 360 * 30) < 0.1, String(total));
  const sea: Pt[][] = [[[0, 0], [0, 10], [10, 10], [10, 0]], [[40, 0], [40, 10], [50, 10], [50, 0]]];
  const ocean = clipPolygon(sea, win), wet = (x: number, y: number): boolean => ocean.some(p => pointInPolygon(p, x, y) > 0);
  assert.ok(wet(90, 0)); assert.ok(!wet(5, 5)); assert.ok(!wet(45, 5)); assert.ok(wet(25, 5));
});

test('lines are cut at the window edge and resampling meets its tolerance', () => {
  const l = clipLine([[170, 0], [175, 5], [-175, 15], [-170, 20]]).sort((a, b) => a[0]![1] - b[0]![1]);
  assert.equal(l.length, 2);
  assert.deepEqual([l[0]!.at(-1)!, l[1]![0]!].map(p => p.map(v => Math.round(v * 1e9) / 1e9)), [[180, 10], [-180, 10]]);
  const p = projection('laea', { lat0: 40 }), tol = 500;
  const path = resample([[-60, 10], [60, 10]], (a, b) => p.forward(a, b), tol, 'linear', false);
  for (let i = 0; i < 2000; i++) {
    const q = p.forward(-60 + (120 * i) / 2000, 10);
    let d = Infinity;
    for (let k = 0; k + 1 < path.length; k++) {
      const [ax, ay] = path[k]!, [bx, by] = path[k + 1]!, t = Math.max(0, Math.min(1, ((q[0] - ax) * (bx - ax) + (q[1] - ay) * (by - ay)) / ((bx - ax) ** 2 + (by - ay) ** 2)));
      d = Math.min(d, Math.hypot(ax + t * (bx - ax) - q[0], ay + t * (by - ay) - q[1]));
    }
    assert.ok(d < tol * 1.05, String(d));
  }
});
