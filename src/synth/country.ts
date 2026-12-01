import { MinHeap } from '../core/heap.js';
import { Rng, fbm } from '../core/rng.js';
import type { Feature, FeatureCollection } from '../formats/geojson.js';
import { labelPoint, pointInPolygon } from '../geom/algorithms.js';
import { overlay } from '../geom/overlay.js';
import type { MultiPolygon, Polygon, Pt } from '../geom/types.js';
import { area } from '../geom/types.js';
import { voronoi } from '../geom/voronoi.js';
import { generateCity } from '../network/streets.js';
import { contours, levelRange } from '../terrain/contours.js';
import { erode, makeDem, sample, type Dem } from '../terrain/grid.js';
import { drainage, streams } from '../terrain/hydrology.js';
import { polygonGeometry } from '../formats/geojson.js';
import { Names } from './names.js';

/** Side of the sheet in metres; map coordinates are metres with y growing southwards from the north-west corner. */
export const SHEET = 1_000_000;

export interface Town { name: string; x: number; y: number; rank: number; population: number }
export interface Country { dem: Dem; layers: Record<string, FeatureCollection>; towns: Town[]; capital: Town }

const fc = (features: Feature[]): FeatureCollection => ({ type: 'FeatureCollection', features });
const line = (p: readonly Pt[], properties: Record<string, unknown>): Feature =>
  ({ type: 'Feature', properties, geometry: { type: 'LineString', coordinates: p.map(q => [q[0], q[1]]) } });
const poly = (m: MultiPolygon, properties: Record<string, unknown>): Feature => ({ type: 'Feature', properties, geometry: polygonGeometry(m) });

/** Chaikin corner cutting; open lines keep their ends. */
export function smooth(p: readonly Pt[], closed: boolean, times: number): Pt[] {
  let q = [...p];
  for (let t = 0; t < times; t++) {
    const o: Pt[] = [], n = q.length;
    if (!closed) o.push(q[0]!);
    for (let i = 0; i < (closed ? n : n - 1); i++) {
      const a = q[i]!, b = q[(i + 1) % n]!;
      o.push([a[0] * 0.75 + b[0] * 0.25, a[1] * 0.75 + b[1] * 0.25], [a[0] * 0.25 + b[0] * 0.75, a[1] * 0.25 + b[1] * 0.75]);
    }
    if (!closed) o.push(q[n - 1]!);
    q = o;
  }
  return q;
}

/** Closed contour rings as polygons with the area above the level (the sheet's rim must lie below it). */
function above(d: Dem, level: number, soft: number): MultiPolygon {
  const rings = contours(d, [level]).filter(c => c.closed && c.points.length >= 4).map(c => [smooth(c.points, true, soft).map(p => [p[0] * d.cell, p[1] * d.cell] as Pt)]);
  return overlay(rings, [], 'union', { rule: 'evenodd' });
}

/** Least-cost path over the lattice; climbing and water cost extra, existing roads are cheap. */
function roadPath(d: Dem, cost: Float64Array, a: number, b: number): number[] {
  const { w, h } = d, dist = new Map<number, number>([[a, 0]]), prev = new Map<number, number>(), heap = new MinHeap();
  const bx = b % w, by = Math.floor(b / w);
  heap.push(0, a);
  const done = new Set<number>();
  while (heap.size) {
    const u = heap.pop();
    if (u === b) break;
    if (done.has(u)) continue;
    done.add(u);
    const x = u % w, y = Math.floor(u / w);
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
      if (Math.abs(dx) + Math.abs(dy) === 0 || (dx % 2 === 0 && dy % 2 === 0)) continue;
      const nx = x + dx, ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
      const v = ny * w + nx, l = Math.hypot(dx, dy), climb = Math.abs(d.z[v]! - d.z[u]!) / 60;
      const c = dist.get(u)! + l * (cost[v]! + cost[u]!) / 2 + climb;
      if (c < (dist.get(v) ?? Infinity)) { dist.set(v, c); prev.set(v, u); heap.push(c + Math.hypot(nx - bx, ny - by) * 0.22, v); }
    }
  }
  if (!prev.has(b)) return [];
  const out = [b];
  while (out[out.length - 1] !== a) out.push(prev.get(out[out.length - 1]!)!);
  return out.reverse();
}

/** An invented island country: terrain, coast, rivers, lakes, provinces, woods, towns, streets, roads and rails. */
export function generateCountry(seed: number, size = 320): Country {
  const r = new Rng(seed), names = new Names(seed + 5), cell = SHEET / (size - 1);
  const dem = makeDem(size, size, cell, (x, y) => {
    const u = x / (size - 1), v = y / (size - 1), wx = 0.09 * fbm(u * 3, v * 3 + 7, seed + 1, 5), wy = 0.09 * fbm(u * 3 + 4, v * 3, seed + 2, 5);
    const px = (u + wx - 0.5) * 2, py = (v + wy - 0.5) * 2;
    const edge = Math.max(Math.abs(u - 0.5), Math.abs(v - 0.5)) * 2;
    const mass = 0.46 - 0.8 * Math.hypot(px * 0.9, py * 1.12) ** 1.8 + 1.15 * fbm(u * 3.3 + 2, v * 3.3, seed + 3, 7);
    const ridge = 1 - 2.2 * Math.abs(fbm(u * 3.4 + wx * 3, v * 3.4 + wy * 3, seed + 4, 6));
    const inland = Math.min(0.3, Math.max(0, mass));
    return Math.max(-60, mass * 240) + inland * 3600 * Math.max(0, ridge) ** 1.5 + 260 * inland * fbm(u * 14, v * 14, seed + 6, 4) - (edge > 0.93 ? (edge - 0.93) * 9000 : 0);
  });
  erode({ ...dem, cell: 60 }, seed + 8, size * size * 0.7);
  const land = above(dem, 0, 1).filter(p => area([p]) > 4e7);
  const main = land.reduce((m, p) => (area([p]) > area([m]) ? p : m));
  const isLand = (x: number, y: number): boolean => pointInPolygon(main, x, y) > 0;

  // Rivers from drainage, lakes where pits were filled deep.
  const flow = drainage(dem), rivers: Feature[] = [], px = (p: readonly [number, number]): Pt => [p[0] * cell, p[1] * cell];
  const trunks = streams(dem, flow, 150).filter(s => s.points.length > 4 && s.points.some(p => dem.z[p[1] * size + p[0]]! > 0));
  for (const s of trunks) {
    const pts: Pt[] = [];
    for (const p of s.points) { pts.push(px(p)); if (dem.z[p[1] * size + p[0]]! <= 0) break; }
    if (pts.length < 3) continue;
    const tail = pts[pts.length - 1]!, jit = pts.map((p, i) => (i === 0 || p === tail ? p : [p[0] + cell * 0.7 * fbm(p[0] / 9000, p[1] / 9000, seed + 11, 3), p[1] + cell * 0.7 * fbm(p[0] / 9000 + 5, p[1] / 9000, seed + 12, 3)] as Pt));
    const acc = Math.round(Math.min(1e6, s.acc));
    rivers.push(line(smooth(jit, false, 2), { flow: acc, ...(acc > 900 ? { name: names.river() } : {}) }));
  }
  const pit = makeDem(size, size, cell, (x, y) => { const i = y * size + x; return dem.z[i]! > 0 ? flow.filled[i]! - dem.z[i]! : -1; });
  const lakes = above(pit, 6, 2).filter(p => area([p]) > 3e7);

  // Towns: score sites by water and lowland, keep them apart.
  const towns: Town[] = [];
  const score = (x: number, y: number): number => {
    const i = Math.round(y / cell) * size + Math.round(x / cell), z = dem.z[i]!;
    if (z < 2 || lakes.some(l => pointInPolygon(l, x, y) >= 0)) return -1;
    let near = 0;
    for (let k = 0; k < 8; k++) { const q = sample(dem, x / cell + 2.5 * Math.cos(k * 0.785), y / cell + 2.5 * Math.sin(k * 0.785)); if (q < 0) near++; }
    return Math.max(0, 1 - z / 500) + (near >= 1 && near <= 4 ? 0.9 : 0) + Math.min(1, Math.log10(flow.acc[i]! + 1) / 3.5) + 0.3 * r.next();
  };
  const tiers: [number, number, number][] = [[1, 4, 120e3], [2, 10, 62e3], [3, 34, 34e3], [4, 150, 15e3]];
  for (const [rank, n, gap] of tiers) for (let k = 0; k < n; k++) {
    let best: Pt | null = null, bs = 0;
    for (let t = 0; t < 70; t++) {
      const x = r.range(0.05, 0.95) * SHEET, y = r.range(0.05, 0.95) * SHEET;
      if (!isLand(x, y) || towns.some(q => Math.hypot(q.x - x, q.y - y) < gap)) continue;
      const s = score(x, y);
      if (s > bs) { bs = s; best = [x, y]; }
    }
    if (best) towns.push({ name: names.town(), x: best[0], y: best[1], rank: towns.length === 0 ? 0 : rank, population: Math.round(10 ** (6.2 - rank * 0.75 + r.range(-0.2, 0.2))) });
  }
  const capital = towns[0]!;
  capital.population = 2_140_000;

  // Provinces: warped Voronoi around the larger towns, cut to the coast.
  const provSeeds = towns.filter(t => t.rank <= 2).map(t => [t.x, t.y] as Pt);
  const raw = voronoi(provSeeds, { x0: -1e5, y0: -1e5, x1: SHEET + 1e5, y1: SHEET + 1e5 });
  const wobble = (p: Pt): Pt => [p[0] + 26e3 * fbm(p[0] / 9e4, p[1] / 9e4, seed + 21, 4), p[1] + 26e3 * fbm(p[0] / 9e4 + 3, p[1] / 9e4 + 8, seed + 22, 4)];
  const provinces = raw.map((c, i) => {
    const ring: Pt[] = [];
    c.forEach((p, k) => {
      // Sample each border on a fixed lattice direction so both neighbours get the same points.
      const q = c[(k + 1) % c.length]!, [a, b] = p[0] < q[0] || (p[0] === q[0] && p[1] < q[1]) ? [p, q] : [q, p], n = Math.max(1, Math.round(Math.hypot(a[0] - b[0], a[1] - b[1]) / 6000));
      const pts = Array.from({ length: n + 1 }, (_, m) => wobble([a[0] + ((b[0] - a[0]) * m) / n, a[1] + ((b[1] - a[1]) * m) / n]));
      ring.push(...(a === p ? pts : pts.reverse()).slice(0, -1));
    });
    return { name: i === 0 ? `${capital.name} District` : names.region(), shape: overlay([[ring]], land, 'intersection') };
  }).filter(p => p.shape.length);

  // Roads: link towns by least-cost paths, big ones first; travelled cells become cheap.
  const cost = Float64Array.from(dem.z, (z, i) => (z < 0 ? 40 : flow.filled[i]! - z > 6 ? 30 : 1 + (flow.acc[i]! > 900 ? 1.2 : 0)));
  const at = (t: Town): number => Math.round(t.y / cell) * size + Math.round(t.x / cell);
  const road = new Map<string, number>();
  const join = (a: Town, b: Town, cls: number): void => {
    const p = roadPath(dem, cost, at(a), at(b));
    for (let i = 0; i + 1 < p.length; i++) {
      const k = p[i]! < p[i + 1]! ? `${p[i]},${p[i + 1]}` : `${p[i + 1]},${p[i]}`;
      road.set(k, Math.min(road.get(k) ?? 9, cls));
      cost[p[i]!] = Math.min(cost[p[i]!]!, 0.3);
    }
  };
  towns.forEach((t, i) => {
    if (i === 0) return;
    const near = towns.slice(0, i).sort((a, b) => Math.hypot(a.x - t.x, a.y - t.y) - Math.hypot(b.x - t.x, b.y - t.y));
    near.slice(0, t.rank <= 2 ? 2 : 1).forEach(q => join(t, q, t.rank <= 1 ? 1 : t.rank === 2 ? 2 : 3));
  });
  const roads = chains(road).map(c => line(smooth(c.path.map(v => px([v % size, Math.floor(v / size)])), false, 2), { class: c.cls }));
  // Rail: a spanning tree over the larger towns, drawn a little off the roads.
  const rails: Feature[] = [], hubs = towns.filter(t => t.rank <= 2), inTree = new Set([0]);
  while (inTree.size < hubs.length) {
    let bi = -1, bj = -1, bd = Infinity;
    for (const i of inTree) hubs.forEach((t, j) => { const d = Math.hypot(t.x - hubs[i]!.x, t.y - hubs[i]!.y); if (!inTree.has(j) && d < bd) { bd = d; bi = i; bj = j; } });
    inTree.add(bj);
    const p = roadPath(dem, Float64Array.from(dem.z, (z, i) => (z < 0 ? 40 : flow.filled[i]! - z > 6 ? 30 : 1)), at(hubs[bi]!), at(hubs[bj]!));
    if (p.length > 2) rails.push(line(smooth(p.filter((_, i) => i % 3 === 0 || i === p.length - 1).map(v => [(v % size) * cell + cell * 0.3, Math.floor(v / size) * cell - cell * 0.3] as Pt), false, 3), {}));
  }

  const relief = [150, 350, 650, 1000].map(l => poly(above(dem, l, 2).filter(p => area([p]) > 2e7), { height: l })).filter(f => f.geometry && 'coordinates' in f.geometry && f.geometry.coordinates.length);
  const relief100 = contours(dem, levelRange(dem, 100).filter(l => l > 0)).filter(c => c.points.length > 7).map(c => {
    const p = smooth(c.points, c.closed, 1).map(px);
    return line(c.closed ? [...p, p[0]!] : p, { height: c.level });
  });
  const woodNoise = makeDem(size, size, cell, (x, y) => {
    const z = dem.z[y * size + x]!;
    return x < 2 || y < 2 || x > size - 3 || y > size - 3 ? -1 : Math.min(fbm(x / 14, y / 14, seed + 31, 4) - 0.12, (z - 12) / 60, (850 - z) / 500);
  });
  const woods = overlay(above(woodNoise, 0, 2).filter(p => area([p]) > 2.5e7), lakes, 'difference');
  const streets: Feature[] = [], urban: Polygon[] = [];
  for (const t of towns) {
    if (t.rank > 3) continue;
    const n = t.rank === 0 ? 26 : t.rank === 1 ? 18 : t.rank === 2 ? 11 : 7, c = generateCity(seed + Math.round(t.x), n, n, 420);
    const seen = new Set<string>();
    c.net.edges.forEach(e => {
      const k = e.from < e.to ? `${e.from},${e.to}` : `${e.to},${e.from}`;
      if (seen.has(k)) return;
      seen.add(k);
      const q = [e.from, e.to].map(v => [t.x + c.net.x[v]! - c.width / 2, t.y + c.net.y[v]! - c.height / 2] as Pt);
      if (q.some(p => Math.hypot(p[0] - t.x, p[1] - t.y) > c.width * 0.52 || sample(dem, p[0] / cell, p[1] / cell) < 1)) return;
      streets.push(line(q, { kind: e.kind, name: e.name ?? '' }));
    });
    urban.push([Array.from({ length: 40 }, (_, i) => {
      const a = (i * Math.PI) / 20, q = c.width * (0.47 + 0.08 * fbm(Math.cos(a) * 2 + t.x, Math.sin(a) * 2, seed, 3));
      return [t.x + q * Math.cos(a), t.y + q * Math.sin(a)] as Pt;
    })]);
  }
  const built = overlay(overlay(urban, land, 'intersection'), lakes, 'difference');
  return {
    dem, towns, capital,
    layers: {
      contours: fc(relief100),
      land: fc(land.map((p, i) => poly([p], { id: i }))), relief: fc(relief), woods: fc(woods.map(p => poly([p], {}))), urban: fc(built.map(p => poly([p], {}))),
      provinces: fc(provinces.map((p, i) => poly(p.shape, { name: p.name, tint: i % 5 }))),
      lakes: fc(lakes.map(p => poly([p], { name: `${names.river()} Water` }))),
      rivers: fc(rivers), rails: fc(rails), roads: fc(roads), streets: fc(streets),
      provinceLabels: fc(provinces.map(p => {
        const b = p.shape.reduce((m, q) => (area([q]) > area([m]) ? q : m)), l = labelPoint(b, 3000);
        return { type: 'Feature' as const, properties: { name: p.name }, geometry: { type: 'Point' as const, coordinates: [l.x, l.y] } };
      })),
      towns: fc(towns.map(t => ({ type: 'Feature' as const, properties: { name: t.name, rank: t.rank, population: t.population }, geometry: { type: 'Point' as const, coordinates: [t.x, t.y] } }))),
    },
  };
}

/** Merge lattice edges of equal class into long chains, breaking at junctions. */
function chains(edges: Map<string, number>): { path: number[]; cls: number }[] {
  const nb = new Map<number, [number, number][]>();
  for (const [k, c] of edges) {
    const [a, b] = k.split(',').map(Number) as [number, number];
    (nb.get(a) ?? nb.set(a, []).get(a)!).push([b, c]); (nb.get(b) ?? nb.set(b, []).get(b)!).push([a, c]);
  }
  const done = new Set<string>(), key = (a: number, b: number): string => (a < b ? `${a},${b}` : `${b},${a}`), out: { path: number[]; cls: number }[] = [];
  const node = (v: number): boolean => { const n = nb.get(v)!; return n.length !== 2 || n[0]![1] !== n[1]![1]; };
  const walk = (a: number, b: number, cls: number): void => {
    if (done.has(key(a, b))) return;
    const path = [a];
    for (;;) {
      done.add(key(a, b)); path.push(b);
      if (node(b)) break;
      const c = nb.get(b)!.find(e => e[0] !== a)![0];
      if (done.has(key(b, c))) break;
      a = b; b = c;
    }
    out.push({ path, cls });
  };
  for (const [a, l] of nb) if (node(a)) for (const [b, c] of l) walk(a, b, c);
  for (const [a, l] of nb) for (const [b, c] of l) walk(a, b, c);
  return out;
}
