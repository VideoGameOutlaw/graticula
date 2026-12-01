// Timings on this machine: node dist/test/bench.js. Each figure is the median of five runs.
import { cpus } from 'node:os';
import { Rng } from '../src/core/rng.js';
import { decodeTile, encodeTile } from '../src/formats/mvt.js';
import { WGS84 } from '../src/geodesy/ellipsoid.js';
import { Geodesic } from '../src/geodesy/geodesic.js';
import { Triangulation } from '../src/geom/cdt.js';
import { opPredicate, overlayGrid } from '../src/geom/overlay.js';
import { RTree } from '../src/geom/rtree.js';
import type { Pt } from '../src/geom/types.js';
import { ContractionHierarchy } from '../src/network/ch.js';
import { CustomisableRoutes } from '../src/network/crp.js';
import { astar, dijkstra, Landmarks, type PathResult } from '../src/network/search.js';
import { generateCity } from '../src/network/streets.js';
import { generateTransit, raptor } from '../src/network/transit.js';
import { TransverseMercator } from '../src/proj/tmerc.js';
import { drainage } from '../src/terrain/hydrology.js';
import { syntheticDem } from '../src/terrain/synthetic.js';

const r = new Rng(1);
function time(f: () => void): number {
  const t = Array.from({ length: 5 }, () => { const s = performance.now(); f(); return performance.now() - s; });
  return t.sort((a, b) => a - b)[2]!;
}
const say = (name: string, v: string): void => console.log(`${name.padEnd(52)}${v}`);
const rate = (n: number, ms: number): string => `${((n / ms) * 1000).toLocaleString('en-GB', { maximumFractionDigits: 0 })} per second`;

console.log(`${cpus()[0]?.model ?? 'unknown processor'}, Node ${process.version}`);
const pts = Array.from({ length: 20000 }, () => [r.range(-90, 90), r.range(-180, 180), r.range(-90, 90), r.range(-180, 180)] as const);
const g = new Geodesic(), tm = new TransverseMercator(WGS84);
say('geodesic inverse, random points', rate(pts.length, time(() => { for (const p of pts) g.inverse(...p); })));
say('geodesic direct', rate(pts.length, time(() => { for (const p of pts) g.direct(p[0], p[1], p[3], 5e6); })));
say('transverse Mercator forward', rate(pts.length, time(() => { for (const p of pts) tm.forward(0, p[0], p[1] / 6); })));

const blob = (n: number, cx: number): Pt[] => Array.from({ length: n }, (_, i) => { const a = (i * 2 * Math.PI) / n, d = 4e6 * r.range(0.8, 1); return [Math.round(cx + d * Math.cos(a)), Math.round(d * Math.sin(a))] as Pt; });
for (const n of [100, 1000, 10000]) { const a = [blob(n, -1e6)], b = [blob(n, 1e6)]; say(`overlay intersection, 2 x ${n} edges`, `${time(() => { overlayGrid(a, b, opPredicate('intersection', 'evenodd')); }).toFixed(2)} ms`); }
const cloud: Pt[] = Array.from({ length: 20000 }, () => [r.next(), r.next()]);
say('Delaunay triangulation, 20,000 points', `${time(() => { new Triangulation(cloud); }).toFixed(0)} ms`);
const boxes = Array.from({ length: 50000 }, () => { const x = r.next(), y = r.next(); return { x0: x, y0: y, x1: x + 0.002, y1: y + 0.002 }; });
say('R-tree bulk load, 50,000 boxes', `${time(() => { RTree.bulk(boxes); }).toFixed(0)} ms`);
const tree = RTree.bulk(boxes), qs = boxes.slice(0, 2000).map(b => ({ ...b, x1: b.x0 + 0.02, y1: b.y0 + 0.02 }));
let found = 0;
say('R-tree query', rate(qs.length, time(() => { found = 0; for (const q of qs) found += tree.search(q).length; })) + ` (${(found / qs.length).toFixed(0)} hits each)`);

const { net } = generateCity(7, 64, 50), s = net.states;
say('street network', `${net.n} crossings, ${net.edges.length} directed streets, ${s.m} allowed turns`);
let ch!: ContractionHierarchy, crp!: CustomisableRoutes, lm!: Landmarks;
const once = (f: () => void): string => { const t = performance.now(); f(); return `${(performance.now() - t).toFixed(0)} ms`; };
say('contraction hierarchy build', once(() => { ch = new ContractionHierarchy(s); }) + `, ${ch.shortcuts} shortcuts`);
say('CRP partition and first customisation', once(() => { crp = new CustomisableRoutes(s, 700); }));
say('CRP new weights (customise again)', once(() => { crp.customise(s.weight); }));
say('ALT, 8 landmarks', once(() => { lm = new Landmarks(s, 8); }));
const trips = Array.from({ length: 200 }, () => [r.int(0, net.n - 1), r.int(0, net.n - 1)] as const), v = net.maxSpeed();
const engines: [string, (a: number, b: number) => PathResult][] = [
  ['Dijkstra', (a, b) => dijkstra(s, net.sources(a), net.targets(b))], ['A*', (a, b) => astar(s, net.sources(a), net.targets(b), v)],
  ['ALT', (a, b) => lm.query(net.sources(a), net.targets(b))], ['CRP', (a, b) => crp.query(net.sources(a), net.targets(b))],
  ['contraction hierarchy', (a, b) => ch.query(net.sources(a), net.targets(b))]];
for (const [name, f] of engines) {
  let settled = 0;
  const ms = time(() => { settled = 0; for (const [a, b] of trips) settled += f(a, b).settled; });
  say(`query, ${name}`, `${(ms / trips.length).toFixed(3)} ms, ${Math.round(settled / trips.length)} settled`);
}
const small = generateCity(7, 46, 34).net, tr = generateTransit(3, small.x, small.y, 24, (a, b) => { const p = dijkstra(small.states, small.sources(a), small.targets(b)).path; return p.length ? [a, ...p.map(e => small.edges[e]!.to)] : []; });
const jq = Array.from({ length: 200 }, () => [r.int(0, tr.tt.stops - 1), r.int(0, tr.tt.stops - 1), r.int(7 * 3600, 20 * 3600)] as const);
say(`RAPTOR, ${tr.tt.stops} stops, ${tr.tt.routes.reduce((n, q) => n + q.trips.length, 0)} trips`, `${(time(() => { for (const q of jq) raptor(tr.tt, ...q); }) / jq.length).toFixed(3)} ms`);
const tile = encodeTile([{ name: 'a', extent: 4096, features: Array.from({ length: 500 }, (_, i) => ({ id: i, kind: 'line' as const, properties: { k: i % 5 }, paths: [Array.from({ length: 20 }, () => [r.int(0, 4096), r.int(0, 4096)] as Pt)] })) }]);
say(`decode a ${(tile.length / 1024).toFixed(0)} KB vector tile (10,000 vertices)`, `${time(() => { decodeTile(tile); }).toFixed(2)} ms`);
say('terrain 220 x 220, 26,000 droplets', once(() => { syntheticDem(21, 220, 40, 26000); }));
const dem = syntheticDem(21, 220, 40, 2000);
say('drainage 220 x 220', `${time(() => { drainage(dem); }).toFixed(0)} ms`);
