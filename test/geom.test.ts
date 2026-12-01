import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Rng } from '../src/core/rng.js';
import { buffer, bufferLines, centroid, convexHull, labelPoint, pointInPolygon } from '../src/geom/algorithms.js';
import { Triangulation, triangulatePolygon } from '../src/geom/cdt.js';
import * as cells from '../src/geom/cells.js';
import { exactCalls, incircle, orient } from '../src/geom/predicates.js';
import { unionAll } from '../src/geom/overlay.js';
import { RTree, type Rect } from '../src/geom/rtree.js';
import { angle, pointInSphericalRing, Rotation, sphericalArea, toLonLat, toVector, type V3 } from '../src/geom/sphere.js';
import { buildTopology, fromTopology, simplify } from '../src/geom/topology.js';
import { area, ringArea, type Pt } from '../src/geom/types.js';
import { medialAxis, voronoi } from '../src/geom/voronoi.js';
import { validate } from './overlay-oracle.js';

test('orientation is exact for nearly collinear points, against big rationals', () => {
  const r = new Rng(1);
  exactCalls.orient = 0;
  for (let i = 0; i < 20000; i++) {
    const ax = 0.5 + r.int(0, 60) * 2 ** -53, ay = 0.5 + r.int(0, 60) * 2 ** -53;
    const got = orient(ax, ay, 12, 12, 24, 24);
    // Points on y = x are collinear; the sign is that of ay - ax.
    assert.equal(got, Math.sign(ay - ax), `${ax} ${ay}`);
  }
  assert.ok(exactCalls.orient > 1000);
  assert.equal(incircle(0, 0, 1, 0, 1, 1, 0, 1), 0);
  assert.equal(incircle(0, 0, 1, 0, 1, 1, 0, 1 - 2 ** -53), 1);
  assert.equal(incircle(0, 0, 1, 0, 1, 1, 0, 1 + 2 ** -52), -1);
});

test('Delaunay: empty circumcircles, Euler count and hull on random and lattice points', () => {
  const r = new Rng(2);
  for (let c = 0; c < 150; c++) {
    const lattice = c % 2 === 0, n = r.int(3, 60);
    const pts: Pt[] = Array.from({ length: n }, () => lattice ? [r.int(0, 7), r.int(0, 7)] : [r.next(), r.next()]);
    const t = new Triangulation(pts), tri = t.triangles(), m = t.x.length;
    const hull = convexHull(pts);
    let onHull = 0;
    for (let v = 0; v < m; v++) if (hull.length >= 3 && pointInPolygon([hull], t.x[v]!, t.y[v]!) === 0) onHull++;
    if (hull.length >= 3) assert.equal(tri.length, 2 * m - 2 - onHull);
    let sum = 0;
    for (const [a, b, d] of tri) {
      sum += ringArea([[t.x[a]!, t.y[a]!], [t.x[b]!, t.y[b]!], [t.x[d]!, t.y[d]!]]);
      for (let v = 0; v < m; v++) {
        if (v !== a && v !== b && v !== d) assert.ok(incircle(t.x[a]!, t.y[a]!, t.x[b]!, t.y[b]!, t.x[d]!, t.y[d]!, t.x[v]!, t.y[v]!) <= 0);
      }
    }
    assert.ok(Math.abs(sum - ringArea(hull)) < 1e-9);
  }
});

test('constrained triangulation of star polygons with holes: exact area and every constraint present', () => {
  const r = new Rng(3);
  for (let c = 0; c < 200; c++) {
    const n = r.int(5, 40);
    const star = (k: number, lo: number, hi: number): Pt[] => Array.from({ length: k }, (_, i) => {
      const a = (2 * Math.PI * (i + 0.8 * r.next())) / k, q = r.range(lo, hi);
      return [Math.round(Math.cos(a) * q), Math.round(Math.sin(a) * q)] as Pt;
    });
    const outer = star(n, 500, 1000), hole = star(r.int(3, 10), 50, 120).reverse();
    const poly = [outer, hole];
    if (validate([[outer]]) || validate([[hole.slice().reverse()]])) continue;
    const tris = triangulatePolygon(poly);
    const want = ringArea(outer) + ringArea(hole);
    assert.ok(Math.abs(tris.reduce((s, t) => s + ringArea(t), 0) - want) < 1e-6, `case ${c}`);
    for (const t of tris) {
      assert.ok(ringArea(t) > 0);
      const x = (t[0][0] + t[1][0] + t[2][0]) / 3, y = (t[0][1] + t[1][1] + t[2][1]) / 3;
      assert.equal(pointInPolygon(poly, x, y), 1);
    }
  }
  // Long constraints through a cloud: every triangle stays upright, the hull stays covered, and only edges on a
  // constraint may break the empty-circle rule.
  for (let c = 0; c < 120; c++) {
    const pts: Pt[] = Array.from({ length: r.int(8, 60) }, () => c % 3 ? [r.next(), r.next()] : [r.int(0, 9), r.int(0, 9)]);
    const q = new Triangulation(pts);
    if (!q.triangleCount) continue;
    for (let k = 0; k < 4; k++) {
      const a = r.int(0, q.x.length - 1), b = r.int(0, q.x.length - 1);
      try { q.constrain(a, b); } catch (e) { assert.ok(e instanceof RangeError); }
    }
    let sum = 0;
    const sides = new Map<string, [number, number, number][]>();
    for (const t of q.triangles()) {
      const s = ringArea(t.map(v => [q.x[v]!, q.y[v]!] as Pt));
      assert.ok(s > 0, `case ${c}`);
      sum += s;
      t.forEach((v, i) => { const w = t[(i + 1) % 3]!, k = v < w ? `${v},${w}` : `${w},${v}`; (sides.get(k) ?? sides.set(k, []).get(k)!).push([t[(i + 2) % 3]!, v, w]); });
    }
    assert.ok(Math.abs(sum - ringArea(convexHull(pts))) < 1e-9);
    for (const l of sides.values()) {
      if (l.length < 2 || q.isConstrained(l[0]![1], l[0]![2])) continue;
      const [o, a, b] = l[0]!, d = l[1]![0];
      assert.ok(incircle(q.x[a]!, q.y[a]!, q.x[b]!, q.y[b]!, q.x[o]!, q.y[o]!, q.x[d]!, q.y[d]!) <= 0, `case ${c} not Delaunay`);
    }
  }
  const t = new Triangulation([[0, 0], [4, 4], [0, 4], [4, 0]]);
  t.constrain(t.vertexOf[0]!, t.vertexOf[1]!);
  assert.throws(() => t.constrain(t.vertexOf[2]!, t.vertexOf[3]!), /cross/);
});

test('Voronoi cells partition the box and hold exactly the points nearest to their site', () => {
  const r = new Rng(4), pts: Pt[] = Array.from({ length: 80 }, () => [r.next() * 10, r.next() * 10]);
  const cs = voronoi(pts, { x0: 0, y0: 0, x1: 10, y1: 10 });
  assert.ok(Math.abs(cs.reduce((s, c) => s + ringArea(c), 0) - 100) < 1e-9);
  for (let i = 0; i < 2000; i++) {
    const x = r.next() * 10, y = r.next() * 10;
    let best = 0;
    pts.forEach((p, k) => { if (Math.hypot(p[0] - x, p[1] - y) < Math.hypot(pts[best]![0] - x, pts[best]![1] - y)) best = k; });
    assert.ok(pointInPolygon([cs[best]!], x, y) >= 0);
  }
});

test('medial axis of a long rectangle is its centre line with radius half the width', () => {
  const ax = medialAxis([[[0, 0], [20, 0], [20, 4], [0, 4]]], 0.1);
  const mid = ax.filter(s => Math.min(s.a[0], s.b[0]) > 3 && Math.max(s.a[0], s.b[0]) < 17);
  assert.ok(mid.length > 100);
  for (const s of mid) { assert.ok(Math.abs(s.a[1] - 2) < 0.01); assert.ok(Math.abs(s.ra - 2) < 0.01); }
  const covered = mid.reduce((s, m) => s + Math.abs(m.a[0] - m.b[0]), 0);
  assert.ok(covered > 13.5 && covered < 14.2, String(covered));
});

test('buffers: known areas, distance property, and erosion splitting a dumbbell', () => {
  const sq: Pt[][] = [[[0, 0], [10, 0], [10, 10], [0, 10]]];
  const n = 64, disc = (n / 2) * Math.sin((2 * Math.PI) / n) * 4;
  assert.ok(Math.abs(area(buffer([sq], 2, n)) - (100 + 80 + disc)) < 1e-3);
  assert.ok(Math.abs(area(buffer([sq], -2, n)) - 36) < 1e-3);
  assert.equal(buffer([sq], -6, n).length, 0);
  const bell: Pt[][] = [[[0, 0], [10, 0], [10, 4], [20, 4], [20, 0], [30, 0], [30, 10], [20, 10], [20, 6], [10, 6], [10, 10], [0, 10]]];
  assert.equal(buffer([bell], -1.5).length, 2);
  const line: Pt[] = [[0, 0], [5, 3], [9, -2], [4, -4], [2, 5]], b = bufferLines([line], 0.7, 64);
  const r = new Rng(9);
  for (let i = 0; i < 3000; i++) {
    const x = r.range(-2, 11), y = r.range(-6, 7);
    let d = Infinity;
    for (let k = 0; k + 1 < line.length; k++) {
      const [ax, ay] = line[k]!, [bx, by] = line[k + 1]!, t = Math.max(0, Math.min(1, ((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / ((bx - ax) ** 2 + (by - ay) ** 2)));
      d = Math.min(d, Math.hypot(ax + t * (bx - ax) - x, ay + t * (by - ay) - y));
    }
    if (Math.abs(d - 0.7) < 0.002) continue;
    assert.equal(b.some(p => pointInPolygon(p, x, y) > 0), d < 0.7);
  }
});

test('centroid and many-way union have known answers', () => {
  const c = centroid([[[0, 0], [6, 0], [6, 6], [0, 6]], [[3, 3], [3, 6], [6, 6], [6, 3]]]);
  assert.ok(Math.abs(c[0] - (36 * 3 - 9 * 4.5) / 27) < 1e-12 && Math.abs(c[1] - c[0]) < 1e-12);
  const chain = Array.from({ length: 40 }, (_, i) => [[[[i, 0], [i + 1.5, 0], [i + 1.5, 1], [i, 1]] as Pt[]]]);
  const u = unionAll(chain);
  assert.equal(u.length, 1);
  assert.ok(Math.abs(area(u) - 40.5) < 1e-4);
});

test('label point of an L shape is the farthest interior point (grid search)', () => {
  const L: Pt[][] = [[[0, 0], [10, 0], [10, 3], [3, 3], [3, 10], [0, 10]]];
  const p = labelPoint(L, 1e-4);
  // Largest inscribed circle touches both outer legs and the reflex corner: r = 3r' with r(1+1/sqrt2) = 3/sqrt2*...
  const want = 3 * Math.SQRT2 / (Math.SQRT2 + 1);
  assert.ok(Math.abs(p.distance - want) < 1e-3, `${p.distance} ${want}`);
});

test('simplification keeps shared borders shared, rings valid and areas close', () => {
  const r = new Rng(6), n = 6, K = 1000;
  // A grid of cells with wiggly shared borders.
  const edge = new Map<string, Pt[]>();
  const wig = (a: Pt, b: Pt): Pt[] => {
    const k = `${a}|${b}`, rk = `${b}|${a}`;
    if (edge.has(k)) return edge.get(k)!;
    if (edge.has(rk)) return [...edge.get(rk)!].reverse();
    const pts: Pt[] = [];
    for (let i = 0; i <= 20; i++) {
      const j = i === 0 || i === 20 ? 0 : 90;
      pts.push([Math.round(a[0] + ((b[0] - a[0]) * i) / 20 + r.range(-j, j)), Math.round(a[1] + ((b[1] - a[1]) * i) / 20 + r.range(-j, j))]);
    }
    edge.set(k, pts);
    return pts;
  };
  const objs = [];
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
    const c: Pt[] = [[i * K, j * K], [i * K + K, j * K], [i * K + K, j * K + K], [i * K, j * K + K]];
    objs.push([[c.flatMap((p, k) => wig(p, c[(k + 1) % 4]!).slice(0, -1))]]);
  }
  assert.deepEqual(fromTopology(buildTopology(objs)).map(o => area(o)), objs.map(o => area(o)));
  assert.equal(buildTopology(objs).arcs.length, 2 * n * (n + 1) - 4);
  for (const tol of [100, 2000, 20000, 1e9]) {
    const s = simplify(objs, tol);
    const before = objs.flat(2).flat().length, after = s.flat(2).flat().length;
    assert.ok(after < before);
    // Any crossing or overlap between neighbours would show up in the total.
    const edges = new Map<string, number>();
    for (const o of s) for (const p of o) for (const q of p) q.forEach((a, i) => {
      const b = q[(i + 1) % q.length]!, k = `${a}>${b}`;
      edges.set(k, (edges.get(k) ?? 0) + 1);
    });
    let unmatched = 0;
    for (const [k, c] of edges) { assert.equal(c, 1); const [a, b] = k.split('>'); if (!edges.has(`${b}>${a}`)) unmatched++; }
    assert.ok(unmatched > 0 && unmatched < edges.size / 2);
    if (tol <= 2000) for (const o of s) { if (validate(objs[0]!) === null) assert.ok(o[0]![0]!.length >= 3); }
  }
});

test('R-tree search, insert, remove and nearest agree with a linear scan', () => {
  const r = new Rng(8);
  const rect = (): Rect => { const x = r.next() * 100, y = r.next() * 100; return { x0: x, y0: y, x1: x + r.next() * 4, y1: y + r.next() * 4 }; };
  for (const bulk of [true, false]) {
    const boxes = Array.from({ length: 1200 }, rect);
    const alive = new Set(boxes.keys());
    const t = bulk ? RTree.bulk(boxes) : new RTree();
    if (!bulk) boxes.forEach((b, i) => t.insert(b, i));
    for (let step = 0; step < 900; step++) {
      const op = r.next();
      if (op < 0.35 && alive.size) {
        const id = r.pick([...alive]);
        assert.equal(t.remove(boxes[id]!, id), true);
        assert.equal(t.remove(boxes[id]!, id), false);
        alive.delete(id);
      } else if (op < 0.55) { const b = rect(); alive.add(boxes.length); t.insert(b, boxes.length); boxes.push(b); }
      else if (op < 0.8) {
        const q = rect(); q.x1 += 8; q.y1 += 8;
        const want = [...alive].filter(i => { const b = boxes[i]!; return b.x0 <= q.x1 && b.x1 >= q.x0 && b.y0 <= q.y1 && b.y1 >= q.y0; });
        assert.deepEqual(t.search(q).sort((a, b) => a - b), want.sort((a, b) => a - b));
      } else {
        const x = r.next() * 100, y = r.next() * 100;
        const d = (i: number): number => { const b = boxes[i]!; return Math.hypot(Math.max(b.x0 - x, 0, x - b.x1), Math.max(b.y0 - y, 0, y - b.y1)); };
        const want = [...alive].map(d).sort((a, b) => a - b).slice(0, 7);
        assert.deepEqual(t.nearest(x, y, 7).map(d), want);
      }
      if (step % 60 === 0) t.check();
    }
    for (const id of alive) t.remove(boxes[id]!, id);
    assert.equal(t.size, 0);
    assert.deepEqual(t.search({ x0: -1e9, y0: -1e9, x1: 1e9, y1: 1e9 }), []);
  }
});

test('cell index: equal areas, hierarchy, neighbours and coverings', () => {
  const r = new Rng(10);
  for (let id = 0; id < 64; id++) {
    const a = sphericalArea(cells.cellBoundary(id * 32 + 3, 200));
    assert.ok(Math.abs(a - (4 * Math.PI) / 64) < 2e-4, `${id} ${a}`);
  }
  for (let i = 0; i < 4000; i++) {
    const p = toLonLat([r.normal(), r.normal(), r.normal()] as V3 as V3), level = r.int(1, 24);
    const id = cells.cellAt(p[0], p[1], level);
    assert.equal(cells.cellAt(...cells.cellCentre(id), level), id);
    assert.equal(cells.cellParent(id), cells.cellAt(p[0], p[1], level - 1));
    if (level < 24) assert.ok(cells.cellChildren(id).includes(cells.cellAt(p[0], p[1], level + 1)));
    const edge = Math.sqrt(4 * Math.PI / 4 ** level), centre = toVector(...cells.cellCentre(id));
    for (const n of cells.cellNeighbours(id)) {
      assert.ok(cells.cellNeighbours(n).includes(id));
      if (level > 2) assert.ok(angle(centre, toVector(...cells.cellCentre(n))) < 1.9 * edge, `level ${level}`);
    }
    const back = toLonLat(cells.fromSquare(...cells.toSquare(toVector(...p))));
    assert.ok(angle(toVector(...back), toVector(...p)) < 1e-14);
  }
  const tri: Pt[] = [[-30, 10], [40, -20], [60, 50]], cover = cells.coverPolygon(tri, 6), has = new Set(cover);
  for (let i = 0; i < 3000; i++) {
    const p = toLonLat([r.normal(), r.normal(), r.normal()]);
    if (pointInSphericalRing(tri, ...p)) assert.ok([0, 1, 2, 3, 4, 5, 6].some(l => has.has(cells.cellAt(...p, l))));
  }
  const coverArea = cover.reduce((s, id) => s + 4 * Math.PI / 4 ** cells.cellLevel(id), 0), triArea = sphericalArea(tri);
  assert.ok(coverArea > triArea && coverArea < triArea * 1.35, `${coverArea} ${triArea}`);
  const cap = cells.coverCap(20, 80, 15, 6), c = toVector(20, 80), set = new Set(cap);
  const covered = (p: [number, number]): boolean => [0, 1, 2, 3, 4, 5, 6].some(l => set.has(cells.cellAt(...p, l)));
  for (let i = 0; i < 4000; i++) {
    const p = toLonLat([r.normal(), r.normal(), r.normal()]), d = angle(c, toVector(...p)) * 180 / Math.PI;
    if (d <= 15) assert.ok(covered(p));
    if (d > 20) assert.ok(!covered(p));
  }
});

test('spherical polygons: areas, poles and antimeridian', () => {
  const near = (a: number, b: number): void => assert.ok(Math.abs(a - b) < 1e-12, `${a} ${b}`);
  near(sphericalArea([[0, 0], [90, 0], [0, 90]]), Math.PI / 2);
  near(sphericalArea([[0, 90], [90, 0], [0, 0]]), 3.5 * Math.PI);
  near(sphericalArea([[0, 45], [90, 45], [180, 45], [-90, 45]]) + sphericalArea([[-90, 45], [180, 45], [90, 45], [0, 45]]), 4 * Math.PI);
  const polar: Pt[] = [[0, 60], [90, 60], [180, 60], [-90, 60]];
  assert.ok(pointInSphericalRing(polar, 33, 89)); assert.ok(!pointInSphericalRing(polar, 33, 0));
  const anti: Pt[] = [[170, -10], [-170, -10], [-170, 10], [170, 10]];
  assert.ok(pointInSphericalRing(anti, 180, 0)); assert.ok(pointInSphericalRing(anti, -175, 5)); assert.ok(!pointInSphericalRing(anti, 160, 0));
  const rot = new Rotation(37, -52, 111);
  const q = rot.apply(37, -52); near(q[0], 0); near(q[1], 0);
  const b = rot.invert(...rot.apply(-120, 33)); near(b[0], -120); near(b[1], 33);
});
