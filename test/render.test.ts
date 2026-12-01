import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Rng } from '../src/core/rng.js';
import { Camera } from '../src/render/camera.js';
import { alongPath, placeLabels, type LabelCandidate, type PlacementMemory } from '../src/render/placement.js';
import { compile, compileStyle, parseColour, StyleError } from '../src/render/style.js';
import { COUNTRY_STYLE } from '../src/render/country-style.js';
import { Archive, writeArchive } from '../src/formats/archive.js';
import { decodeTile, groupRings } from '../src/formats/mvt.js';
import { buildTiles } from '../src/tiles/tiler.js';
import { ringArea, type Pt } from '../src/geom/types.js';
import { polygonGeometry, type FeatureCollection } from '../src/formats/geojson.js';
import { generatePlanet } from '../src/synth/planet.js';
import { densify, Rotation, sphericalArea } from '../src/geom/sphere.js';
import { projection } from '../src/proj/registry.js';
import { panelPolygon, panelsOf } from '../src/render/panels.js';

const ev = (e: unknown, zoom = 0, props: Record<string, unknown> = {}): unknown => compile(e)({ zoom, props });

test('style expressions evaluate to known values', () => {
  assert.equal(ev(['interpolate', ['linear'], ['zoom'], 2, 10, 6, 30], 3), 15);
  assert.equal(ev(['interpolate', ['exponential', 2], ['zoom'], 0, 0, 2, 3], 1), 1);
  assert.equal(ev(['interpolate', ['linear'], ['zoom'], 0, '#000000', 1, '#ff8040'], 0.5), 'rgba(128,64,32,1)');
  assert.equal(ev(['step', ['zoom'], 'a', 3, 'b', 5, 'c'], 4.9), 'b');
  assert.equal(ev(['match', ['get', 'k'], ['x', 'y'], 1, 'z', 2, 9], 0, { k: 'y' }), 1);
  assert.equal(ev(['case', ['>', ['get', 'n'], 3], 'big', 'small'], 0, { n: 3 }), 'small');
  assert.equal(ev(['concat', ['upcase', ['get', 'a']], '-', ['to-string', ['+', 1, 2]]], 0, { a: 'q' }), 'Q-3');
  assert.equal(ev(['coalesce', ['get', 'none'], 7]), 7);
  assert.equal(ev(['get', 'constructor']), null);
  assert.equal(ev(['all', ['has', 'a'], ['in', ['get', 'a'], [1, 2]]], 0, { a: 2 }), true);
  assert.deepEqual(parseColour('#abc'), [170, 187, 204, 1]);
  for (const bad of [['nope'], ['get'], ['interpolate', ['linear'], ['zoom'], 2, 1, 1, 2], ['toString', 1], {}, [1, 2], ['case', true, 1]]) assert.throws(() => compile(bad), StyleError);
  assert.throws(() => compileStyle([{ id: 'a', type: 'fill', source: 's', paint: { width: 2 } }]), StyleError);
  assert.ok(compileStyle(COUNTRY_STYLE).length > 12);
});

test('camera: project and unproject invert, and zooming keeps the point under the cursor', () => {
  const r = new Rng(1);
  for (let i = 0; i < 500; i++) {
    const c = new Camera(r.next(), r.next(), r.range(0, 8), r.range(-3, 3), 800, 500), p: Pt = [r.range(0, 800), r.range(0, 500)], w = c.unproject(...p), q = c.project(...w);
    assert.ok(Math.hypot(p[0] - q[0], p[1] - q[1]) < 1e-6);
    c.around(...p, r.range(0, 8), r.range(-3, 3));
    const k = c.project(...w);
    assert.ok(Math.hypot(p[0] - k[0], p[1] - k[1]) < 1e-6);
  }
  assert.equal(new Camera(0.5, 0.5, 0, 0, 512, 512).tiles(2).length, 16);
});

const measure = (t: string, s: number): number => [...t].length * s * 0.5;

test('labels never overlap, stay on screen, and keep identity over a zoom sweep', () => {
  const r = new Rng(2), pts = Array.from({ length: 110 }, (_, i) => ({ x: r.next(), y: r.next(), key: `t${i}`, text: `Town${i}`, priority: r.int(0, 4) }));
  const mem: PlacementMemory = { shown: new Map() };
  let flips = 0, kept = 0, prev = new Map<string, unknown>();
  for (let z = 0; z <= 3; z += 0.02) {
    const c = new Camera(0.5, 0.5, z, 0, 700, 500);
    const cands: LabelCandidate[] = pts.map(p => ({ key: p.key, text: p.text, size: 12, priority: p.priority, anchor: c.project(p.x, p.y), gap: 4, sides: ['right', 'left', 'above', 'below'], layer: 'x' }));
    const out = placeLabels(cands, measure, { width: 700, height: 500 }, mem);
    assert.ok(z > 1.5 || out.length > 3);
    assert.equal(new Set(out.map(o => o.candidate.key)).size, out.length);
    for (let i = 0; i < out.length; i++) {
      const a = out[i]!.glyphs[0]!;
      assert.ok(a.x - a.width / 2 >= -0.1 && a.x + a.width / 2 <= 700.1 && a.y >= 0 && a.y <= 500);
      for (let j = 0; j < i; j++) {
        const b = out[j]!.glyphs[0]!;
        assert.ok(Math.abs(a.x - b.x) >= (a.width + b.width) / 2 - 1 || Math.abs(a.y - b.y) >= 11, 'overlap');
      }
    }
    const now = new Map(mem.shown as Map<string, unknown>);
    for (const [k, s] of prev) if (now.has(k)) { kept++; if (now.get(k) !== s) flips++; }
    prev = now;
  }
  assert.ok(flips / kept < 0.025, `${flips}/${kept}`);
});

test('placement memory stops equal-priority labels from swapping', () => {
  const a = (x: number): LabelCandidate[] => [
    { key: 'b', text: 'Bbbbbb', size: 12, priority: 1, anchor: [100, 100], layer: '' },
    { key: 'a', text: 'Aaaaaa', size: 12, priority: 1, anchor: [100 + x, 100], layer: '' }];
  const mem: PlacementMemory = { shown: new Map([['b', null]]) };
  for (const x of [30, 10, 30, 5]) assert.deepEqual(placeLabels(a(x), measure, { width: 300, height: 300 }, mem).map(p => p.candidate.key), ['b']);
  assert.deepEqual(placeLabels(a(10), measure, { width: 300, height: 300 }, { shown: new Map() }).map(p => p.candidate.key), ['a']);
});

test('curved text follows the path, reads left to right and refuses sharp bends', () => {
  const arc: Pt[] = Array.from({ length: 60 }, (_, i) => [200 + 150 * Math.cos(Math.PI + (i * Math.PI) / 59), 200 + 150 * Math.sin(Math.PI + (i * Math.PI) / 59)]);
  for (const path of [arc, [...arc].reverse()]) {
    const g = alongPath(path, 'Meridian', 14, measure, Math.PI * 75)!;
    assert.equal(g.map(q => q.text).join(''), 'Meridian');
    for (const q of g) assert.ok(Math.abs(Math.hypot(q.x - 200, q.y - 200) - 150) < 0.6);
    for (let i = 1; i < g.length; i++) {
      assert.ok(g[i]!.x > g[i - 1]!.x);
      assert.ok(Math.abs(Math.hypot(g[i]!.x - g[i - 1]!.x, g[i]!.y - g[i - 1]!.y) - 7) < 0.1);
    }
  }
  assert.equal(alongPath([[0, 0], [50, 0], [50, 50]], 'Abcdefgh', 14, measure, 50), null);
  assert.equal(alongPath([[0, 0], [20, 0]], 'Too long', 14, measure, 10), null);
});

test('tiler: areas add up over tiles, clipped parts match, and shared borders stay flush', () => {
  const cell = (x: number, y: number, w: number, h: number): Pt[][] => [[[x, y], [x + w, y], [x + w, y + h], [x, y + h]]];
  const cols = [0, 0.13, 0.41, 0.77, 1], fc: FeatureCollection = { type: 'FeatureCollection', features: [] };
  for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) fc.features.push({ type: 'Feature', properties: { i, j }, geometry: polygonGeometry([cell(cols[i]!, cols[j]!, cols[i + 1]! - cols[i]!, cols[j + 1]! - cols[j]!)]) });
  const tiles = buildTiles({ a: fc }, { x0: 0, y0: 0, side: 1, maxzoom: 3, buffer: 0, layers: { a: { minzoom: 0, maxzoom: 3 } } });
  const ar = new Archive(writeArchive(tiles, {}));
  assert.equal(ar.tileCount, 1 + 4 + 16 + 64);
  for (let z = 0; z <= 3; z++) {
    let total = 0;
    const per = new Map<string, number>();
    for (let x = 0; x < 2 ** z; x++) for (let y = 0; y < 2 ** z; y++) {
      for (const f of decodeTile(ar.tile(z, x, y)!)[0]!.features) {
        const s = groupRings(f.paths).reduce((t, p) => t + p.reduce((u, q) => u + ringArea(q), 0), 0);
        total += s;
        per.set(`${f.properties['i']},${f.properties['j']}`, (per.get(`${f.properties['i']},${f.properties['j']}`) ?? 0) + s);
      }
    }
    assert.equal(total, (4096 * 2 ** z) ** 2);
    const want = (cols[2]! - cols[1]!) * (cols[4]! - cols[3]!);
    assert.ok(Math.abs(per.get('1,3')! / total - want) < 1e-3);
  }
});

test('planet: neighbouring countries share borders and total land plus sea is the sphere', () => {
  const p = generatePlanet(7, 4, 14);
  const edges = new Map<string, number>();
  let land = 0;
  for (const c of p.countries) for (const r of c.rings) {
    const a = sphericalArea(r);
    land += a > 2 * Math.PI ? a - 4 * Math.PI : a;
    r.forEach((q, i) => { const k = `${q}>${r[(i + 1) % r.length]}`; edges.set(k, (edges.get(k) ?? 0) + 1); });
  }
  assert.ok(land > 0.2 * 4 * Math.PI && land < 0.7 * 4 * Math.PI);
  let shared = 0;
  for (const [k, n] of edges) { assert.equal(n, 1); const [a, b] = k.split('>'); if (edges.has(`${b}>${a}`)) shared++; }
  assert.equal(shared / 2, p.borders.reduce((s, l) => s + l.length - 1, 0));
  assert.equal(edges.size - shared, p.coast.reduce((s, l) => s + l.length - 1, 0));
});

test('cutting and projecting keeps every country\'s area on every equal-area map, at any centre', () => {
  const planet = generatePlanet(7, 4, 14), r = new Rng(12);
  for (const id of ['cylindrical-equal-area', 'laea', 'sinusoidal', 'mollweide', 'hammer', 'eckert4', 'equal-earth', 'goode', 'interrupted-sinusoidal', 'albers', 'bonne']) {
    const p = id === 'albers' ? projection(id, { lat0: 35, lat1: 20, lat2: 55 }) : projection(id, { lat0: id === 'bonne' ? 35 : 0 }), panels = panelsOf(p), R2 = p.ellipsoid.a ** 2;
    for (const [lon, lat, gamma] of [[10, 20, 0], [0, 0, 0], [0, 90, 0], ...Array.from({ length: 5 }, () => [r.range(-180, 180), r.range(-90, 90), r.range(-180, 180)])] as [number, number, number][]) {
      const rot = new Rotation(lon, lat, gamma);
      for (const c of planet.countries) {
        const rings = c.rings.map(q => densify(q, 1, true).map(v => rot.apply(v[0], v[1])));
        let got = 0, want = 0;
        for (const q of panels) for (const o of panelPolygon(rings, q, 3000)) got += ringArea(o);
        for (const q of c.rings) { const a = sphericalArea(q); want += a > 2 * Math.PI ? a - 4 * Math.PI : a; }
        assert.ok(Math.abs(got / R2 - want) < 0.0035 + want * 0.002, `${id} at ${lon},${lat},${gamma} ${c.name}: ${got / R2} vs ${want}`);
      }
    }
  }
});

test('layers without a minzoom stay visible below zoom 0, where small screens open', () => {
  const layers = compileStyle(COUNTRY_STYLE), open = Math.log2(343 / 512);
  for (const id of ['relief', 'coast', 'roads-1', 'province-names'])
    assert.ok(open >= (layers.find(l => l.id === id)?.minzoom ?? Infinity), id);
});
