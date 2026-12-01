import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Rng } from '../src/core/rng.js';
import { opPredicate, overlay, overlayGrid, type FillRule, type Op } from '../src/geom/overlay.js';
import { area, type MultiPolygon } from '../src/geom/types.js';
import { exactArea, oracleAreas, pip, validate, winding } from './overlay-oracle.js';

type P = [number, number];
const OPS: Op[] = ['union', 'intersection', 'difference', 'xor'];
const CASES = Number(process.env['OVERLAY_CASES'] ?? 1);

/** Closed walk with steps in the eight compass directions, always on even coordinates. */
function octilinear(r: Rng, size: number): P[] {
  const ring: P[] = [[2 * r.int(0, size), 2 * r.int(0, size)]];
  const n = r.int(3, 9);
  for (let i = 0; i < n; i++) {
    const [x, y] = ring[ring.length - 1]!;
    const dx = r.int(-1, 1), dy = r.int(-1, 1), len = 2 * r.int(1, size);
    const nx = x + dx * len, ny = y + dy * len;
    if (nx < 0 || ny < 0 || nx > 2 * size || ny > 2 * size) continue;
    ring.push([nx, ny]);
  }
  // Close with an axis leg and, if needed, a second one.
  const [x, y] = ring[ring.length - 1]!;
  if (x !== ring[0]![0] && y !== ring[0]![1]) ring.push([ring[0]![0], y]);
  return ring;
}

test('octilinear overlays match an exact triangle raster, with all identities and validity', () => {
  const r = new Rng(11);
  let n = 0;
  for (let c = 0; c < 6000 * CASES; c++) {
    const size = r.int(2, 6);
    const A = Array.from({ length: r.int(1, 2) }, () => octilinear(r, size));
    const B = Array.from({ length: r.int(1, 2) }, () => octilinear(r, size));
    const rule: FillRule = r.bool() ? 'evenodd' : 'nonzero';
    const truth = { union: 0, intersection: 0, difference: 0, xor: 0 };
    const on = (w: number): boolean => (rule === 'evenodd' ? (w & 1) !== 0 : w !== 0);
    // Each even cell of side 1 is split by both diagonals into four triangles of area 1/4.
    for (let x = 0; x < 2 * size; x++) for (let y = 0; y < 2 * size; y++) {
      for (const [ox, oy] of [[0.5, 0.17], [0.5, 0.83], [0.17, 0.5], [0.83, 0.5]] as const) {
        const a = on(A.reduce((s, k) => s + winding(k, x + ox, y + oy), 0));
        const b = on(B.reduce((s, k) => s + winding(k, x + ox, y + oy), 0));
        if (a || b) truth.union += 0.25;
        if (a && b) truth.intersection += 0.25;
        if (a && !b) truth.difference += 0.25;
        if (a !== b) truth.xor += 0.25;
      }
    }
    for (const op of OPS) {
      const res: MultiPolygon = overlayGrid(A, B, opPredicate(op, rule)).polygons;
      assert.equal(validate(res), null, `case ${c} ${op} ${rule}: ${JSON.stringify([A, B])}`);
      assert.equal(exactArea(res), truth[op], `case ${c} ${op} ${rule}: ${JSON.stringify([A, B])}`);
      n++;
    }
  }
  assert.ok(n >= 24000);
});

test('general overlays agree with exact rational areas, containment samples and area identities', () => {
  const r = new Rng(5), K = 2 ** 16;
  for (let c = 0; c < 4000 * CASES; c++) {
    const lim = r.pick([4, 8, 20, 60]);
    const ring = (): P[] => Array.from({ length: r.int(3, 6) }, () => [r.int(0, lim), r.int(0, lim)] as P);
    const a = [ring()], b = [ring()];
    if (r.bool(0.25)) b[0]![0] = a[0]![0]!;
    if (r.bool(0.2)) { b[0]![0] = a[0]![1]!; b[0]![1] = a[0]![0]!; }
    const rule = r.bool() ? 'evenodd' as const : 'nonzero' as const;
    const truth = oracleAreas(a, b, rule);
    const up = (k: P[][]): P[][] => k.map(q => q.map(p => [p[0] * K, p[1] * K]));
    const A = up(a), B = up(b), got = {} as Record<Op, number>;
    let per = 0;
    for (const q of [...A, ...B]) q.forEach((p, i) => { const t = q[(i + 1) % q.length]!; per += Math.hypot(p[0] - t[0], p[1] - t[1]); });
    for (const op of OPS) {
      const res: MultiPolygon = overlayGrid(A, B, opPredicate(op, rule)).polygons;
      assert.equal(validate(res), null, `case ${c} ${op}: ${JSON.stringify([a, b, rule])}`);
      got[op] = exactArea(res);
      // Snapping moves each edge by at most half a pixel diagonal.
      assert.ok(Math.abs(got[op] - truth[op] * K * K) <= per * 0.75 + 4, `case ${c} ${op} ${got[op] - truth[op] * K * K} vs ${per}`);
      for (let k = 0; k < 6; k++) {
        const x = r.range(0, lim * K), y = r.range(0, lim * K);
        const near = [...A, ...B].some(q => q.some((p, i) => dist(p, q[(i + 1) % q.length]!, x, y) < 1.5));
        if (near) continue;
        const on = (rs: P[][]): boolean => {
          const w = rs.reduce((s, q) => s + winding(q, x, y), 0);
          return rule === 'evenodd' ? (w & 1) !== 0 : w !== 0;
        };
        const ia = on(A), ib = on(B);
        const want = op === 'union' ? ia || ib : op === 'intersection' ? ia && ib : op === 'difference' ? ia && !ib : ia !== ib;
        const have = res.some(p => pip(p[0]!, x, y) && !p.slice(1).some(h => pip(h, x, y)));
        assert.equal(have, want, `case ${c} ${op} at ${x},${y}`);
      }
    }
    // On one shared arrangement these hold exactly.
    assert.equal(got.union - got.intersection, got.xor);
    const back = exactArea(overlayGrid(B, A, opPredicate('difference', rule)).polygons);
    assert.equal(got.difference + back, got.xor);
  }
});

function dist(a: P, b: P, x: number, y: number): number {
  const dx = b[0] - a[0], dy = b[1] - a[1], l = dx * dx + dy * dy;
  const t = l === 0 ? 0 : Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / l));
  return Math.hypot(a[0] + t * dx - x, a[1] + t * dy - y);
}

test('dense crossings on the bare grid (heavy snapping) still give valid polygons and identities', () => {
  const r = new Rng(77);
  for (let c = 0; c < 2500 * CASES; c++) {
    const lim = r.int(5, 30), ring = (): P[] => Array.from({ length: r.int(4, 14) }, () => [r.int(0, lim), r.int(0, lim)] as P);
    const A = [ring()], B = [ring()], got = {} as Record<Op, number>;
    for (const op of OPS) {
      const res: MultiPolygon = overlayGrid(A, B, opPredicate(op, 'evenodd')).polygons;
      assert.equal(validate(res), null, `case ${c} ${op}: ${JSON.stringify([A, B])}`);
      got[op] = exactArea(res);
    }
    assert.equal(got.union - got.intersection, got.xor);
  }
});

test('floating-point wrapper: known areas and disjoint, nested and touching input', () => {
  const sq = (x: number, y: number, s: number): P[][] => [[[x, y], [x + s, y], [x + s, y + s], [x, y + s]]];
  const near = (a: number, b: number): void => assert.ok(Math.abs(a - b) < 1e-5, `${a} vs ${b}`);
  near(area(overlay([sq(0, 0, 2)], [sq(1, 1, 2)], 'union')), 7);
  near(area(overlay([sq(0, 0, 2)], [sq(1, 1, 2)], 'intersection')), 1);
  const ring = overlay([sq(0, 0, 3)], [sq(1, 1, 1)], 'difference');
  assert.equal(ring.length, 1); assert.equal(ring[0]!.length, 2); near(area(ring), 8);
  assert.equal(overlay([sq(0, 0, 1)], [sq(5, 5, 1)], 'intersection').length, 0);
  assert.equal(overlay([sq(0, 0, 1)], [sq(1, 0, 1)], 'union').length, 1);
  assert.equal(overlay([sq(0, 0, 1)], [sq(1, 1, 1)], 'union').length, 2);
  assert.throws(() => overlay([[[[0, 0], [NaN, 1], [1, 1]]]], [], 'union'), RangeError);
});
