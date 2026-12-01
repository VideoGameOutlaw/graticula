import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const main = fileURLToPath(new URL('../src/cli/main.js', import.meta.url)), dir = mkdtempSync(join(tmpdir(), 'graticula-'));
after(() => rmSync(dir, { recursive: true }));
const p = (n: string): string => join(dir, n);
function cli(args: string[], input?: string): { code: number; out: string; err: string } {
  const r = spawnSync(process.execPath, [main, ...args], { encoding: 'utf8', ...(input === undefined ? {} : { input }) });
  return { code: r.status ?? -1, out: r.stdout, err: r.stderr };
}
const json = (args: string[], input?: string): any => { const r = cli(args, input); assert.equal(r.code, 0, r.err); return JSON.parse(r.out); };
const square = (x: number, s: number): unknown => ({ type: 'Polygon', coordinates: [[[x, x], [x + s, x], [x + s, x + s], [x, x + s], [x, x]]] });

test('geodesic commands', () => {
  const r = json(['geodesic', 'inverse', '40.6', '-73.8', '49.016666666667', '2.55']);
  assert.ok(Math.abs(r.distance - 5853226.2557) < 0.01);
  const d = json(['geodesic', 'direct', '40.6', '-73.8', String(r.azimuth1), String(r.distance)]);
  assert.ok(Math.abs(d.lat - 49.016666666667) < 1e-12);
  assert.equal(json(['geodesic', 'grid', '33.3', '44.4']).mgrs, '38SMB4414084706');
  assert.equal(json(['geodesic', 'line', '0', '0', '0', '90', '--points', '4']).features[0].geometry.coordinates.length, 5);
  assert.ok(Math.abs(json(['geodesic', 'area', '-'], JSON.stringify({ type: 'Polygon', coordinates: [[[0, 0], [90, 0], [0, 90], [0, 0]]] }))[0].area - 63758202715511) < 1);
});

test('project: forward, inverse, distortion and cutting at the antimeridian', () => {
  writeFileSync(p('pt.geojson'), JSON.stringify({ type: 'Point', coordinates: [10, 50] }));
  const f = json(['project', '--to', 'lcc', '--ellipsoid', 'wgs84', '--lon0', '5', p('pt.geojson')]);
  const b = json(['project', '--to', 'lcc', '--ellipsoid', 'wgs84', '--lon0', '5', '--inverse', '-'], JSON.stringify(f));
  assert.ok(Math.abs(b.features[0].geometry.coordinates[0] - 10) < 1e-11);
  assert.ok(Math.abs(json(['project', '--to', 'mercator', '--at', '0,60']).areaScale - 4) < 1e-6);
  const c = json(['project', '--to', 'equirectangular', '--cut', '-'], JSON.stringify({ type: 'Polygon', coordinates: [[[170, -5], [-170, -5], [-170, 5], [170, 5], [170, -5]]] }));
  assert.equal(c.features[0].geometry.type, 'MultiPolygon');
  assert.equal(c.features[0].geometry.coordinates.length, 2);
  // The same square drawn clockwise is still the small region.
  const cw = json(['project', '--to', 'cylindrical-equal-area', '--cut', '-'], JSON.stringify({ type: 'Polygon', coordinates: [[[0, 0], [0, 1], [1, 1], [1, 0], [0, 0]]] }));
  const ring = cw.features[0].geometry.coordinates[0] as number[][];
  const size = Math.abs(ring.reduce((s, q, i) => { const n = ring[(i + 1) % ring.length]!; return s + q[0]! * n[1]! - n[0]! * q[1]!; }, 0)) / 2;
  assert.ok(Math.abs(size / 1.2364e10 - 1) < 0.001, String(size));
  assert.ok(cli(['project', '--list']).out.trim().split('\n').length >= 25);
});

test('overlay, convert and tile on files', () => {
  writeFileSync(p('a.geojson'), JSON.stringify(square(0, 4))); writeFileSync(p('b.geojson'), JSON.stringify(square(2, 4)));
  for (const [op, want] of [['union', 28], ['intersection', 4], ['difference', 12], ['xor', 24]] as const) {
    assert.ok(Math.abs(json(['overlay', op, p('a.geojson'), p('b.geojson')]).features[0].properties.area - want) < 1e-5);
  }
  assert.ok(Math.abs(json(['overlay', 'buffer', p('a.geojson'), '--distance', '-1']).features[0].properties.area - 4) < 1e-5);
  for (const ext of ['wkt', 'wkb', 'shp', 'gix', 'topojson']) {
    assert.equal(cli(['convert', p('a.geojson'), p(`x.${ext}`)]).code, 0);
    assert.equal(cli(['convert', p(`x.${ext}`), p('y.geojson')]).code, 0);
    const a = json(['overlay', 'intersection', p('y.geojson'), p('a.geojson')]).features[0].properties.area;
    assert.ok(Math.abs(a - 16) < 1e-4, `${ext} ${a}`);
  }
  assert.equal(json(['tile', 'build', p('a.geojson'), '-o', p('t.gta'), '--maxzoom', '2']).tiles, 21);
  assert.equal(json(['tile', 'info', p('t.gta')]).tiles, 21);
  const t = json(['tile', 'show', p('t.gta'), '2', '1', '1']);
  assert.equal(t.features[0].properties.layer, 'a');
});

test('route engines agree; contour reads back the DEM it wrote', () => {
  const costs = ['dijkstra', 'astar', 'alt', 'ch', 'crp'].map(e => json(['route', '--city', '4', '--from', '100,100', '--to', '4000,3000', '--engine', e]).features[0].properties.seconds as number);
  for (const c of costs) assert.ok(Math.abs(c - costs[0]!) < 1e-6);
  const line = (a: number[], b: number[]): unknown => ({ type: 'Feature', properties: { speed: 10, oneway: true }, geometry: { type: 'LineString', coordinates: [a, b] } });
  writeFileSync(p('n.geojson'), JSON.stringify({ type: 'FeatureCollection', features: [line([0, 0], [100, 0]), line([100, 0], [100, 100]), line([100, 100], [0, 0])] }));
  assert.equal(json(['route', '--network', p('n.geojson'), '--from', '0,0', '--to', '100,100']).features[0].properties.seconds, 20);
  const c1 = cli(['contour', '--seed', '3', '--size', '32', '--interval', '100', '--dem', p('d.tif')]), c2 = cli(['contour', p('d.tif'), '--interval', '100']);
  assert.equal(c1.code, 0); assert.equal(JSON.parse(c1.out).features.length, JSON.parse(c2.out).features.length);
  assert.equal(readFileSync(p('d.tif')).subarray(0, 2).toString(), 'II');
});

test('bad input gives a one-line message and a non-zero code', () => {
  for (const args of [['nope'], ['geodesic', 'inverse', '1', '2', 'x', '4'], ['geodesic', 'inverse', '91', '2', '3', '4'], ['project', '--to', 'nope', '-'], ['overlay', 'union', '/no/such', '/no'], ['project', '--to', 'mercator', '--wat', '1', '-'], ['tile', 'show', p('missing'), '0', '0', '0'], ['geodesic', 'mgrs', '99ZZZ1']]) {
    const r = cli(args, '{}');
    assert.notEqual(r.code, 0, args.join(' '));
    assert.match(r.err, /^graticula: .+\n$/, r.err);
  }
  assert.equal(cli(['convert', '-', p('z.geojson')], '{"type":"Point","coordinates":[1]}').code, 1);
  assert.match(cli(['--help']).out, /geodesic inverse/);
});
