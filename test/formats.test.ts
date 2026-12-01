import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Rng } from '../src/core/rng.js';
import { Archive, tileId, writeArchive } from '../src/formats/archive.js';
import { FormatError, parseGeoJson, polygonGeometry, polygonsOf, type Feature, type FeatureCollection, type Geometry, type Position } from '../src/formats/geojson.js';
import { readGeoTiff, writeGeoTiff } from '../src/formats/geotiff.js';
import { Gix, writeGix } from '../src/formats/gix.js';
import { decodeTile, encodeTile, type TileFeature, type Value } from '../src/formats/mvt.js';
import { PbReader, PbWriter, unzigzag, zigzag } from '../src/formats/protobuf.js';
import { readShapefile, writeShapefile } from '../src/formats/shapefile.js';
import { decodeTopology, encodeTopology } from '../src/formats/topojson.js';
import { parseWkb, parseWkt, writeWkb, writeWkt } from '../src/formats/wk.js';
import { area } from '../src/geom/types.js';

const r = new Rng(42);
const num = (): number => r.pick([r.normal() * 1e3, r.int(-9, 9), r.normal() * 1e-9, r.normal() * 1e20, 0.1]);

function geometry(depth = 0, z = r.bool(0.3)): Geometry {
  const p = (): Position => (z ? [num(), num(), num()] : [num(), num()]);
  const line = (): Position[] => Array.from({ length: r.int(2, 6) }, p);
  const ring = (): Position[] => { const q = Array.from({ length: r.int(3, 6) }, p); return [...q, [...q[0]!]]; };
  const many = <T>(f: () => T): T[] => Array.from({ length: r.int(1, 3) }, f);
  switch (r.int(0, depth > 2 ? 5 : 6)) {
    case 0: return { type: 'Point', coordinates: p() };
    case 1: return { type: 'MultiPoint', coordinates: line() };
    case 2: return { type: 'LineString', coordinates: line() };
    case 3: return { type: 'MultiLineString', coordinates: many(line) };
    case 4: return { type: 'Polygon', coordinates: many(ring) };
    case 5: return { type: 'MultiPolygon', coordinates: many(() => many(ring)) };
    default: return { type: 'GeometryCollection', geometries: many(() => geometry(depth + 1, z)) };
  }
}

test('WKT and WKB round trips are exact, and known encodings match', () => {
  for (let i = 0; i < 2000; i++) {
    const g = geometry();
    assert.deepEqual(parseWkb(writeWkb(g)), g);
    assert.deepEqual(parseWkt(writeWkt(g)), g);
    assert.deepEqual(parseGeoJson(JSON.stringify(g)).features[0]!.geometry, g);
  }
  assert.deepEqual(parseWkt('MULTIPOINT (1 2, 3 4)'), { type: 'MultiPoint', coordinates: [[1, 2], [3, 4]] });
  assert.equal(Buffer.from(writeWkb({ type: 'Point', coordinates: [1, 2] })).toString('hex'), '0101000000000000000000f03f0000000000000040');
  // Big-endian and EWKB with an SRID.
  assert.deepEqual(parseWkb(Buffer.from('00000000013ff00000000000004000000000000000', 'hex')), { type: 'Point', coordinates: [1, 2] });
  assert.deepEqual(parseWkb(Buffer.from('0101000020e6100000000000000000f03f0000000000000040', 'hex')), { type: 'Point', coordinates: [1, 2] });
});

test('protobuf primitives: known bytes and limits', () => {
  assert.deepEqual([...new PbWriter().varint(300).finish()], [0xac, 2]);
  for (const v of [0, 1, 127, 128, 2 ** 32, 2 ** 53 - 1]) assert.equal(new PbReader(new PbWriter().varint(v).finish()).varint(), v);
  for (const v of [0, -1, 1, -2, 2 ** 31, -(2 ** 31)]) assert.equal(unzigzag(zigzag(v)), v);
  assert.equal(new PbReader(Uint8Array.from([255, 255, 255, 255, 255, 255, 255, 255, 255, 1])).int64(), -1);
  assert.throws(() => new PbReader(Uint8Array.from([255, 255])).varint(), FormatError);
});

test('vector tiles: the specification example and random round trips', () => {
  const poly: TileFeature = { kind: 'polygon', properties: {}, paths: [[[3, 6], [8, 12], [20, 34]]] };
  const enc = encodeTile([{ name: 'a', extent: 4096, features: [poly] }]);
  // Geometry from the MVT specification, section 4.3.5.
  assert.ok(Buffer.from(enc).toString('hex').includes(Buffer.from([9, 6, 12, 18, 10, 12, 24, 44, 15]).toString('hex')));
  const val = (): Value => r.pick<Value>([r.bool(), r.int(-5000, 5000), r.normal(), 'text', 'snowman ☃', -0, 2 ** 52, '', 'true', 1, true]);
  for (let i = 0; i < 600; i++) {
    const features: TileFeature[] = Array.from({ length: r.int(1, 8) }, () => {
      const kind = r.pick(['point', 'line', 'polygon'] as const), min = kind === 'point' ? 1 : kind === 'line' ? 2 : 3;
      const f: TileFeature = {
        kind, properties: Object.fromEntries(Array.from({ length: r.int(0, 4) }, (_, k) => [`k${k}`, val()])),
        paths: Array.from({ length: r.int(1, 3) }, () => Array.from({ length: kind === 'point' ? 1 : r.int(min, 7) }, () => [r.int(-200, 4300), r.int(-200, 4300)] as [number, number])),
      };
      if (r.bool()) f.id = r.int(0, 1e9);
      return f;
    });
    assert.deepEqual(decodeTile(encodeTile([{ name: 'x', extent: 512, features }, { name: 'empty', extent: 4096, features: [] }])),
      [{ name: 'x', extent: 512, features }, { name: 'empty', extent: 4096, features: [] }]);
  }
});

test('tile archive: Hilbert ids are a bijection, deduplication and run lengths', () => {
  for (let z = 0; z <= 5; z++) {
    const ids = new Set<number>();
    for (let x = 0; x < 2 ** z; x++) for (let y = 0; y < 2 ** z; y++) ids.add(tileId(z, x, y));
    assert.equal(ids.size, 4 ** z);
    assert.equal(Math.min(...ids), (4 ** z - 1) / 3);
    assert.equal(Math.max(...ids), (4 ** (z + 1) - 1) / 3 - 1);
  }
  for (let z = 1; z <= 5; z++) {
    // Consecutive ids must be neighbouring tiles.
    const at = new Map<number, [number, number]>();
    for (let x = 0; x < 2 ** z; x++) for (let y = 0; y < 2 ** z; y++) at.set(tileId(z, x, y), [x, y]);
    const ids = [...at.keys()].sort((a, b) => a - b);
    for (let i = 1; i < ids.length; i++) { const a = at.get(ids[i - 1]!)!, b = at.get(ids[i]!)!; assert.equal(Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]), 1); }
  }
  const tiles = [], sea = Uint8Array.from([1, 2, 3]);
  for (let z = 0; z <= 5; z++) for (let x = 0; x < 2 ** z; x++) for (let y = 0; y < 2 ** z; y++) {
    if (r.bool(0.1)) continue;
    tiles.push({ z, x, y, data: r.bool(0.8) ? sea : Uint8Array.from(Array.from({ length: r.int(1, 30) }, () => r.int(0, 255))) });
  }
  const a = new Archive(writeArchive(tiles, { name: 'demo' }));
  assert.equal(a.tileCount, tiles.length);
  assert.ok(a.entryCount < tiles.length * 0.8);
  assert.deepEqual(a.metadata, { name: 'demo' });
  const want = new Map(tiles.map(t => [`${t.z}/${t.x}/${t.y}`, t.data]));
  for (let z = 0; z <= 5; z++) for (let x = 0; x < 2 ** z; x++) for (let y = 0; y < 2 ** z; y++) {
    const g = a.tile(z, x, y), w = want.get(`${z}/${x}/${y}`);
    assert.deepEqual(g && [...g], w ? [...w] : null);
  }
});

function collection(n: number): FeatureCollection {
  const features: Feature[] = Array.from({ length: n }, (_, i) => {
    const x = r.range(-100, 100), y = r.range(-50, 50);
    return { type: 'Feature', id: i, properties: { name: `f${i}`, v: r.int(0, 99) }, geometry: r.bool(0.1) ? null : { type: 'LineString', coordinates: [[x, y], [x + r.next() * 5, y + r.next() * 5]] } };
  });
  return { type: 'FeatureCollection', features };
}

test('GIX: same features back, box queries equal a scan and touch little', () => {
  for (const n of [0, 1, 15, 16, 17, 300, 3000]) {
    const fc = collection(n), g = new Gix(writeGix(fc));
    assert.deepEqual(g.all().features.sort((a, b) => Number(a.id) - Number(b.id)), fc.features);
    for (let k = 0; k < 20; k++) {
      const x = r.range(-100, 100), y = r.range(-50, 50), q = { x0: x, y0: y, x1: x + 8, y1: y + 8 };
      const want = fc.features.filter(f => {
        if (f.geometry?.type !== 'LineString') return false;
        const [a, b] = f.geometry.coordinates as [Position, Position];
        return a[0]! <= q.x1 && b[0]! >= q.x0 && a[1]! <= q.y1 && b[1]! >= q.y0;
      }).map(f => f.id);
      assert.deepEqual(g.search(q).map(f => f.id).sort((a, b) => Number(a) - Number(b)), want);
      if (n === 3000) assert.ok(g.touched.features < 400);
    }
  }
});

test('shapefile: geometry and attributes survive', () => {
  const sq = (x: number, s: number): Position[] => [[x, 0], [x + s, 0], [x + s, s], [x, s], [x, 0]];
  const fc: FeatureCollection = { type: 'FeatureCollection', features: [
    { type: 'Feature', properties: { name: 'Älv', pop: 1200, ratio: -0.25 }, geometry: { type: 'Polygon', coordinates: [sq(0, 10), [[2, 2], [2, 4], [4, 4], [4, 2], [2, 2]]] } },
    { type: 'Feature', properties: { name: 'Two', pop: null, ratio: 1e-7 }, geometry: { type: 'MultiPolygon', coordinates: [[sq(20, 5)], [sq(40, 5)]] } },
    { type: 'Feature', properties: { name: null, pop: 3, ratio: 2 }, geometry: null },
  ] };
  const s = writeShapefile(fc), back = readShapefile(s.shp, s.dbf);
  assert.deepEqual(back.features.map(f => f.properties), fc.features.map(f => f.properties));
  assert.deepEqual(back.features.map(f => area(polygonsOf(f.geometry))), [96, 50, 0]);
  assert.equal(back.features[0]!.geometry!.type, 'Polygon');
  const d = new DataView(s.shx.buffer);
  assert.equal(d.getInt32(24) * 2, s.shx.length);
  assert.equal(d.getInt32(100) * 2, 100);
  for (const g of [{ type: 'Point', coordinates: [1.5, 2] }, { type: 'MultiPoint', coordinates: [[1, 2], [3, 4]] }, { type: 'LineString', coordinates: [[1, 2], [3, 4], [5, 7]] }] as Geometry[]) {
    assert.deepEqual(readShapefile(writeShapefile({ type: 'FeatureCollection', features: [{ type: 'Feature', properties: {}, geometry: g }] }).shp).features[0]!.geometry, g);
  }
});

test('topologies from elsewhere: no transform, nested collections, ids, and damage', () => {
  const arcs = [[[0, 0], [4, 0], [4, 4], [0, 4], [0, 0]]];
  const doc = { type: 'Topology', arcs, objects: { a: { type: 'GeometryCollection', geometries: [{ type: 'Polygon', id: 'p', arcs: [[0]], properties: { k: 1 } }, { type: null }] }, b: { type: 'MultiPolygon', arcs: [[[0]]] } } };
  const f = decodeTopology(doc).features;
  assert.deepEqual(f[0], { type: 'Feature', id: 'p', properties: { k: 1 }, geometry: { type: 'Polygon', coordinates: arcs } });
  assert.equal(f[1]!.geometry, null);
  assert.deepEqual(f[2]!.geometry, f[0]!.geometry);
  assert.equal(decodeTopology(encodeTopology({ type: 'FeatureCollection', features: [f[0]!] })).features[0]!.id, 'p');
  const point = { type: 'Feature' as const, properties: null, geometry: { type: 'Point' as const, coordinates: [1, 2] } };
  assert.throws(() => encodeTopology({ type: 'FeatureCollection', features: [point] }), FormatError);
  for (const bad of [null, 3, {}, { ...doc, transform: {} }, { ...doc, transform: { scale: [1, 1], translate: [0, null] } }, { ...doc, arcs: [null] }, { ...doc, arcs: [[[1]]] }, { ...doc, objects: undefined }, { ...doc, objects: { a: null } },
    { ...doc, objects: { a: { type: 'Polygon' } } }, { ...doc, objects: { a: { type: 'Polygon', arcs: [[7]] } } }, { ...doc, objects: { a: { type: 'Polygon', arcs: [['0']] } } }, { ...doc, objects: { a: { type: 'LineString', arcs: [0] } } }])
    assert.throws(() => decodeTopology(bad), FormatError, JSON.stringify(bad));
});

test('topology format stores a shared border once and keeps areas', () => {
  const f = (x: number): Feature => ({ type: 'Feature', properties: { x }, geometry: polygonGeometry([[[[x, 0], [x + 1, 0], [x + 1, 0.5], [x + 1, 1], [x, 1], [x, 0.5]]]]) });
  const fc: FeatureCollection = { type: 'FeatureCollection', features: [f(0), f(1), f(2)] };
  const t = encodeTopology(fc);
  // Two end loops, two shared borders, and the middle cell's top and bottom.
  assert.equal(t.arcs.length, 6);
  const back = decodeTopology(JSON.parse(JSON.stringify(t)) as typeof t);
  back.features.forEach(x => assert.ok(Math.abs(area(polygonsOf(x.geometry)) - 1) < 1e-5));
  assert.equal(new Set(t.objects['layer']!.geometries.flatMap(g => g.arcs.flat(2)).map(i => (i < 0 ? ~i : i))).size, t.arcs.length);
});

test('GeoTIFF: values and georeferencing round trip for every variant', () => {
  const w = 37, h = 53, data = Float32Array.from({ length: w * h }, (_, i) => (i % 7 === 0 ? -9999 : i % 11 < 5 ? 12 : r.normal() * 1000));
  const base = { width: w, height: h, data, originX: 12.5, originY: -3.25, cellX: 0.01, cellY: 0.02, noData: -9999, epsg: 4326, geographic: true };
  for (const packbits of [false, true]) {
    assert.deepEqual(readGeoTiff(writeGeoTiff(base, { packbits })), base);
    const i16 = readGeoTiff(writeGeoTiff(base, { packbits, int16: true }));
    assert.deepEqual([...i16.data], [...data].map(v => Math.round(v) + 0));
  }
});

test('parsers reject damage with FormatError and never throw anything else', () => {
  const fc = collection(20);
  fc.features = fc.features.filter(f => f.geometry);
  const shp = writeShapefile(fc);
  const raster = { width: 9, height: 9, data: new Float32Array(81).fill(3), originX: 0, originY: 0, cellX: 1, cellY: 1, epsg: 1, geographic: true };
  const seeds: [string, Uint8Array, (b: Uint8Array) => unknown][] = [
    ['wkb', writeWkb(geometry()), parseWkb],
    ['wkb2', writeWkb({ type: 'MultiPolygon', coordinates: [[[[0, 0], [1, 0], [1, 1], [0, 0]]]] }), parseWkb],
    ['mvt', encodeTile([{ name: 'x', extent: 4096, features: [{ kind: 'line', paths: [[[1, 2], [3, 4], [9, 9]]], properties: { a: 1, b: 'q' } }] }]), decodeTile],
    ['gta', writeArchive([{ z: 1, x: 0, y: 0, data: new Uint8Array(9) }, { z: 1, x: 1, y: 0, data: new Uint8Array(4) }], {}), b => { const a = new Archive(b); a.tile(1, 1, 0); }],
    ['gix', writeGix(fc), b => { const g = new Gix(b); g.search({ x0: -200, y0: -90, x1: 200, y1: 90 }); g.all(); }],
    ['shp', shp.shp, b => readShapefile(b)],
    ['dbf', shp.dbf, b => readShapefile(shp.shp, b)],
    ['tif', writeGeoTiff(raster), readGeoTiff], ['tif-pb', writeGeoTiff(raster, { packbits: true }), readGeoTiff],
  ];
  let rejected = 0;
  for (const [name, seed, parse] of seeds) for (let i = 0; i < 2500; i++) {
    let b = Uint8Array.from(seed);
    for (let k = r.int(1, 4); k > 0; k--) b[r.int(0, b.length - 1)] = r.int(0, 255);
    if (r.bool(0.3)) b = b.slice(0, r.int(0, b.length));
    try { parse(b); } catch (e) {
      rejected++;
      assert.ok(e instanceof FormatError, `${name}: ${(e as Error).stack}`);
    }
  }
  const text = '{"type":"Feature","properties":{},"geometry":{"type":"Polygon","coordinates":[[[0,0],[1,0],[1,1],[0,0]]]}}', wkt = writeWkt(geometry());
  for (let i = 0; i < 4000; i++) {
    for (const [src, p] of [[text, parseGeoJson], [wkt, parseWkt]] as const) {
      const a = r.int(0, src.length), m = src.slice(0, a) + r.pick(['', ' ', '(', ']', '1e999', 'null', '{', 'x', '-', ',']) + src.slice(a + r.int(0, 3));
      try { p(m); } catch (e) { rejected++; assert.ok(e instanceof FormatError, `${m}: ${(e as Error).stack}`); }
    }
  }
  assert.ok(rejected > 5000);
});
