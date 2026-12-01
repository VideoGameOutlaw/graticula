import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Rng } from '../src/core/rng.js';
import { pointInPolygon } from '../src/geom/algorithms.js';
import { ringArea } from '../src/geom/types.js';
import { contours, levelRange } from '../src/terrain/contours.js';
import { gradient, hillshade, makeDem, sample, slopeAspect } from '../src/terrain/grid.js';
import { syntheticDem } from '../src/terrain/synthetic.js';
import { DX, DY, drainage, flowPath, streams, watershed } from '../src/terrain/hydrology.js';
import { lineOfSight, viewshed } from '../src/terrain/visibility.js';

test('slope and aspect of planes are exact; hillshade of flat ground is sin(altitude)', () => {
  const d = makeDem(20, 20, 10, (x, y) => 3 * x + 4 * y);
  for (const [x, y] of [[5, 5], [0, 0], [19, 3], [8, 19]] as const) {
    assert.deepEqual(gradient(d, x, y).map(v => Math.round(v * 1e9) / 1e9), [0.3, -0.4]);
    const s = slopeAspect(d, x, y);
    assert.ok(Math.abs(s.slope - Math.atan(0.5) * 180 / Math.PI) < 1e-9);
    assert.ok(Math.abs(s.aspect - (Math.atan2(-0.3, 0.4) * 180 / Math.PI + 360)) < 1e-9);
  }
  assert.ok(Math.abs(hillshade(makeDem(5, 5, 1, () => 7))[12]! - Math.SQRT1_2) < 1e-7);
  assert.ok(Math.abs(sample(d, 3.25, 7.5) - (9.75 + 30)) < 1e-12);
});

test('contours of a cone are circles; every contour closes or ends on the border', () => {
  const d = makeDem(101, 101, 1, (x, y) => 60 - Math.hypot(x - 50, y - 50));
  const c = contours(d, [20]);
  assert.equal(c.length, 1);
  assert.ok(c[0]!.closed);
  for (const [x, y] of c[0]!.points) assert.ok(Math.abs(Math.hypot(x - 50, y - 50) - 40) < 0.01);
  // High ground on the right with y down means positive shoelace area around a hill.
  assert.ok(ringArea(c[0]!.points) > 0);
  const t = syntheticDem(5, 96, 30, 4000);
  for (const k of contours(t, levelRange(t, 25))) {
    if (k.closed) continue;
    for (const p of [k.points[0]!, k.points.at(-1)!]) assert.ok(p[0] === 0 || p[1] === 0 || p[0] === 95 || p[1] === 95);
  }
});

test('contours separate high and low exactly as the bilinear surface does, saddles included', () => {
  const r = new Rng(3);
  let saddles = 0;
  for (let c = 0; c < 400; c++) {
    const n = 7, d = makeDem(n + 2, n + 2, 1, (x, y) => (x === 0 || y === 0 || x > n || y > n ? -100 : r.int(0, 9)));
    const level = r.int(1, 8) + 0.5;
    const cs = contours(d, [level]);
    assert.ok(cs.every(k => k.closed));
    for (let y = 1; y < n; y++) for (let x = 1; x < n; x++) {
      const z = (i: number, j: number): boolean => d.z[j * (n + 2) + i]! >= level;
      if (z(x, y) === z(x + 1, y + 1) && z(x + 1, y) === z(x, y + 1) && z(x, y) !== z(x + 1, y)) saddles++;
    }
    for (let k = 0; k < 60; k++) {
      const x = r.int(1, n), y = r.int(1, n);
      const inside = cs.filter(q => pointInPolygon([q.points], x, y) > 0).length % 2 === 1;
      assert.equal(inside, d.z[y * (n + 2) + x]! >= level);
    }
    // In a saddle cell the high corners are joined when the saddle value is high.
    for (let y = 1; y < n; y++) for (let x = 1; x < n; x++) {
      const o = y * (n + 2) + x, a = d.z[o]!, b = d.z[o + 1]!, e = d.z[o + n + 2]!, f = d.z[o + n + 3]!;
      if (!((a >= level && f >= level && b < level && e < level) || (a < level && f < level && b >= level && e >= level))) continue;
      const s = a + f - b - e, sv = (a * f - b * e) / s, sx = x + (a - e) / s, sy = y + (a - b) / s;
      if (Math.abs(sv - level) < 0.2) continue;
      const inside = cs.filter(q => pointInPolygon([q.points], sx, sy) > 0).length % 2 === 1;
      assert.equal(inside, sv >= level);
    }
  }
  assert.ok(saddles > 1000);
});

test('priority flood matches a brute-force minimax path, and drainage is a forest', () => {
  const r = new Rng(4);
  for (let c = 0; c < 60; c++) {
    const w = r.int(4, 14), h = r.int(4, 14), d = makeDem(w, h, 1, () => (r.bool(0.4) ? r.int(0, 4) : r.next() * 5)), f = drainage(d);
    // Bellman-Ford on the minimax escape level.
    const lv = Float64Array.from({ length: w * h }, (_, i) => {
      const x = i % w, y = Math.floor(i / w);
      return x === 0 || y === 0 || x === w - 1 || y === h - 1 ? d.z[i]! : Infinity;
    });
    for (let ch = true; ch;) {
      ch = false;
      for (let i = 0; i < w * h; i++) for (let e = 0; e < 8; e++) {
        const x = (i % w) + DX[e]!, y = Math.floor(i / w) + DY[e]!;
        if (x < 0 || y < 0 || x >= w || y >= h) continue;
        const v = Math.max(d.z[i]!, lv[y * w + x]!);
        if (v < lv[i]!) { lv[i] = v; ch = true; }
      }
    }
    assert.deepEqual([...f.filled], [...lv]);
    let out = 0;
    for (let i = 0; i < w * h; i++) {
      const p = flowPath(d, f, i % w, Math.floor(i / w));
      assert.ok(p.length <= w * h);
      for (let k = 1; k < p.length; k++) assert.ok(f.filled[p[k]![1] * w + p[k]![0]]! <= f.filled[p[k - 1]![1] * w + p[k - 1]![0]]!);
      const [x, y] = p.at(-1)!;
      assert.ok(x === 0 || y === 0 || x === w - 1 || y === h - 1);
      if (f.dir[i] === -1) out += f.acc[i]!;
      assert.equal(watershed(d, f, i % w, Math.floor(i / w)).reduce((s, v) => s + v, 0), f.acc[i]);
    }
    assert.equal(out, w * h);
  }
});

test('streams join into one tree per outlet and erosion keeps relief sane', () => {
  const d = syntheticDem(9, 128, 30, 16000), f = drainage(d), s = streams(d, f, 80);
  assert.ok(s.length > 10);
  const cells = new Set(s.flatMap(q => q.points.map(p => p.join())));
  let want = 0;
  for (let i = 0; i < f.acc.length; i++) if (f.acc[i]! >= 80) want++;
  assert.ok(Math.abs(cells.size - want) <= want * 0.02 + 2, `${cells.size} ${want}`);
  assert.ok(d.z.every(v => Number.isFinite(v) && v > -2000 && v < 4000));
  const again = syntheticDem(9, 128, 30, 16000);
  assert.deepEqual(again.z, d.z);
});

test('line of sight: walls, curvature and symmetry', () => {
  const flat = makeDem(2001, 3, 100, () => 0);
  // On a bare sphere an eye at height h sees the ground to sqrt(2 R h / (1 - k)).
  for (const h of [2, 10, 100]) {
    const reach = Math.sqrt((2 * 6371008.77 * h) / 0.87) / 100;
    assert.ok(lineOfSight(flat, 0, 1, Math.floor(reach) - 2, 1, { observer: h }).visible);
    assert.ok(!lineOfSight(flat, 0, 1, Math.ceil(reach) + 3, 1, { observer: h }).visible);
    assert.ok(lineOfSight(flat, 0, 1, 1990, 1, { observer: h, radius: Infinity }).visible);
  }
  const wall = makeDem(21, 21, 10, x => (x === 10 ? 30 : 0));
  assert.ok(!lineOfSight(wall, 2, 5, 18, 12).visible);
  assert.deepEqual(lineOfSight(wall, 2, 5, 18, 5, { observer: 5 }).blockedAt !== null, true);
  const v = viewshed(wall, 2, 10, { observer: 5 });
  assert.equal(v[10 * 21 + 10], 1); assert.equal(v[10 * 21 + 15], 0); assert.equal(v[3 * 21 + 5], 1);
  // The viewshed stops early at obstructions; its verdicts must still be those of the full sight line.
  const hill = syntheticDem(4, 40, 30, 1500);
  for (const [x, y, o] of [[3, 30, { observer: 10 }], [20, 20, {}], [39, 0, { observer: 2, target: 5, radius: Infinity }], [12.3, 7.75, { observer: 4 }]] as const) {
    const w = viewshed(hill, x, y, o);
    for (let j = 0; j < 40; j++) for (let i = 0; i < 40; i++) assert.equal(w[j * 40 + i] === 1, lineOfSight(hill, x, y, i, j, o).visible, `${x},${y} to ${i},${j}`);
  }
  // Visibility is mutual when both ends have the same height.
  const d = syntheticDem(2, 48, 30, 2000), r = new Rng(1);
  for (let i = 0; i < 400; i++) {
    const a = [r.int(0, 47), r.int(0, 47), r.int(0, 47), r.int(0, 47)] as const, o = { observer: 2, target: 2, radius: Infinity };
    assert.equal(lineOfSight(d, ...a, o).visible, lineOfSight(d, a[2], a[3], a[0], a[1], o).visible);
  }
});
