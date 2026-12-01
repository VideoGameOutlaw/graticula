#!/usr/bin/env node
import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { Archive, writeArchive } from '../formats/archive.js';
import { FormatError, linesOf, mapPositions, polygonGeometry, polygonsOf, positions, type Feature, type FeatureCollection, type Geometry } from '../formats/geojson.js';
import { readGeoTiff, writeGeoTiff } from '../formats/geotiff.js';
import { decodeTile, groupRings } from '../formats/mvt.js';
import { Ellipsoid, WGS84 } from '../geodesy/ellipsoid.js';
import { Geodesic } from '../geodesy/geodesic.js';
import { Rhumb } from '../geodesy/rhumb.js';
import { fromMgrs, toMgrs, toUtmUps } from '../geodesy/utm.js';
import { buffer } from '../geom/algorithms.js';
import { overlay, type Op } from '../geom/overlay.js';
import { simplify } from '../geom/topology.js';
import { area, type MultiPolygon } from '../geom/types.js';
import { ContractionHierarchy } from '../network/ch.js';
import { CustomisableRoutes } from '../network/crp.js';
import { RoadNetwork, type Edge } from '../network/graph.js';
import { isochrone } from '../network/isochrone.js';
import { astar, dijkstra, Landmarks, type PathResult } from '../network/search.js';
import { generateCity } from '../network/streets.js';
import { clipLine, clipPolygon, resample, type Window } from '../proj/clip.js';
import { densify, sphericalArea } from '../geom/sphere.js';
import { distortion } from '../proj/numeric.js';
import { PROJECTIONS, projection } from '../proj/registry.js';
import type { Params, Projection } from '../proj/types.js';
import { contours, levelRange } from '../terrain/contours.js';
import type { Dem } from '../terrain/grid.js';
import { syntheticDem } from '../terrain/synthetic.js';
import { buildTiles } from '../tiles/tiler.js';
import { Args, UsageError } from './args.js';
import { readAny, writeAny } from './io.js';

const HELP = `graticula <command> [arguments]

  geodesic inverse LAT1 LON1 LAT2 LON2      distance, azimuths and area under the line
  geodesic direct LAT LON AZIMUTH METRES    destination
  geodesic line LAT1 LON1 LAT2 LON2 [--points N] [--rhumb]   GeoJSON line
  geodesic area FILE                        ellipsoidal area and perimeter of each polygon
  geodesic grid LAT LON | geodesic mgrs REF UTM/UPS and MGRS conversion
      [--ellipsoid A,INVERSE_FLATTENING]
  project --to ID [--lon0 --lat0 --lat1 --lat2 --k0] [--ellipsoid wgs84] [--inverse] [--cut] FILE
  project --list | project --to ID --at LON,LAT   list projections; distortion at a point
  overlay union|intersection|difference|xor A B [--grid STEP]
  overlay buffer A --distance D | overlay simplify A --area MIN
  tile build FILE... -o OUT.gta [--maxzoom N] | tile info ARCHIVE | tile show ARCHIVE Z X Y
  route --network FILE | --city SEED --from X,Y --to X,Y [--engine dijkstra|astar|alt|ch|crp]
      [--isochrone SECONDS] [--geographic]
  contour DEM.tif | contour --seed N [--size N]  [--interval METRES] [--dem OUT.tif]
  convert IN OUT        .geojson .topojson .wkt .wkb .shp .gix by extension

FILE may be - for standard input. Results go to standard output, or to -o PATH.`;

function ellipsoidOf(a: Args): Ellipsoid {
  if (!a.has('ellipsoid')) return WGS84;
  const t = a.text('ellipsoid');
  if (t === 'wgs84') return WGS84;
  const v = t.split(',').map(Number);
  if (v.length !== 2 || v.some(x => !Number.isFinite(x))) throw new UsageError('--ellipsoid needs A,INVERSE_FLATTENING');
  return new Ellipsoid(v[0]!, v[1] === 0 ? 0 : 1 / v[1]!);
}

const allPolygons = (fc: FeatureCollection): MultiPolygon => fc.features.flatMap(f => polygonsOf(f.geometry));
const single = (geometry: Geometry, properties: Record<string, unknown>): FeatureCollection =>
  ({ type: 'FeatureCollection', features: [{ type: 'Feature', properties, geometry }] });

/** Run one command and return what it prints: JSON-able data, or text. */
export function run(argv: readonly string[]): unknown {
  const a = new Args(argv.slice(1), ['inverse', 'cut', 'rhumb', 'list', 'geographic', 'help']);
  switch (argv[0]) {
    case 'geodesic': return geodesic(a);
    case 'project': return project(a);
    case 'overlay': return doOverlay(a);
    case 'tile': return tile(a);
    case 'route': return route(a);
    case 'contour': return contour(a);
    case 'convert': a.finish(); writeAny(a.pos(1, 'output file'), readAny(a.pos(0, 'input file'))); return undefined;
    case undefined: case 'help': case '--help': return HELP;
    default: throw new UsageError(`unknown command ${argv[0]}`);
  }
}

function geodesic(a: Args): unknown {
  const mode = a.pos(0, 'geodesic mode');
  if (mode === 'grid') {
    const la = a.num(1, 'latitude'), lo = a.num(2, 'longitude');
    a.finish();
    if (Math.abs(la) > 90) throw new UsageError('latitude outside [-90, 90]');
    const g = toUtmUps(la, lo);
    return { zone: g.zone, hemisphere: g.north ? 'N' : 'S', easting: g.x, northing: g.y, convergence: g.gamma, scale: g.k, mgrs: toMgrs(la, lo) };
  }
  if (mode === 'mgrs') { a.finish(); return fromMgrs(a.pos(1, 'MGRS reference')); }
  const e = ellipsoidOf(a), g = new Geodesic(e);
  if (mode === 'area') {
    a.finish();
    return readAny(a.pos(1, 'file')).features.map((f, i) => {
      let s = 0, per = 0;
      for (const p of polygonsOf(f.geometry)) p.forEach((r, k) => {
        const q = g.polygon(r);
        s += (k === 0 ? 1 : -1) * Math.min(Math.abs(q.area), e.area - Math.abs(q.area));
        per += q.perimeter;
      });
      return { feature: f.id ?? i, area: s, perimeter: per };
    });
  }
  const v = [1, 2, 3, 4].map(i => a.num(i, 'coordinate')) as [number, number, number, number];
  if (Math.abs(v[0]) > 90 || (mode !== 'direct' && Math.abs(v[2]) > 90)) throw new UsageError('latitude outside [-90, 90]');
  if (mode === 'inverse') {
    a.finish();
    const r = g.inverse(...v), h = new Rhumb(e).inverse(...v);
    return { distance: r.s12, azimuth1: r.azi1, azimuth2: r.azi2, arc: r.a12, reducedLength: r.m12, areaUnder: r.S12, rhumbDistance: h.s12, rhumbAzimuth: h.azi12 };
  }
  if (mode === 'direct') {
    a.finish();
    const r = g.direct(...v);
    return { lat: r.lat2, lon: r.lon2, azimuth: r.azi2 };
  }
  if (mode === 'line') {
    const n = a.number('points', 64), rh = a.has('rhumb');
    a.finish();
    if (!(Number.isInteger(n) && n >= 1 && n <= 1e6)) throw new UsageError('--points must be a positive integer');
    const l = g.inverseLine(...v);
    const pts = rh ? new Rhumb(e).sample(...v, n) : l.line.sample(l.length, n);
    return single({ type: 'LineString', coordinates: pts }, { kind: rh ? 'rhumb' : 'geodesic', length: rh ? new Rhumb(e).inverse(...v).s12 : l.length });
  }
  throw new UsageError(`unknown geodesic mode ${mode}`);
}

function windowOf(p: Projection): Window {
  if (p.cut.kind !== 'rect') throw new UsageError(`--cut supports rectangular projections; ${p.id} needs the workbench's renderer`);
  return { lon0: p.lon0, halfWidth: p.cut.lon ?? 180 - 1e-9, south: p.cut.lat0, north: p.cut.lat1 };
}

function project(a: Args): unknown {
  if (a.has('list')) { a.finish(); return PROJECTIONS.map(p => `${p.id.padEnd(26)}${p.name}${p.ellipsoidal ? ' (ellipsoidal)' : ''}`).join('\n'); }
  const params: Params = {};
  for (const k of ['lon0', 'lat0', 'lat1', 'lat2', 'k0'] as const) if (a.has(k)) params[k] = a.number(k);
  if (a.has('ellipsoid')) params.ellipsoid = ellipsoidOf(a);
  const p = projection(a.text('to'), params);
  if (a.has('at')) {
    const [lon, lat] = a.pair('at');
    a.finish();
    const [x, y] = p.forward(lon, lat), d = distortion(p, lon, lat);
    if (!Number.isFinite(x)) throw new UsageError('that point is outside the projection');
    return { x, y, meridianScale: d.h, parallelScale: d.k, areaScale: d.areal, angularDeformation: d.omega, convergence: d.convergence, tissot: [d.a, d.b] };
  }
  const inv = a.has('inverse'), cut = a.has('cut');
  a.finish();
  const fc = readAny(a.pos(0, 'file'));
  const map = (f: Feature): Feature => {
    if (!f.geometry) return f;
    if (cut && !inv) {
      const w = windowOf(p), fwd = (x: number, y: number): [number, number] => p.forward(x, y), polys = polygonsOf(f.geometry);
      if (polys.length) {
        // Files disagree about ring direction, so a shell is taken to hold less than half the sphere and a hole
        // to run the other way.
        const rings = polys.flatMap(q => q.map((r, i) => densify(sphericalArea(r) < 2 * Math.PI === (i === 0) ? r : [...r].reverse(), 1, true)));
        return { ...f, geometry: polygonGeometry(clipPolygon(rings, w).map(q => q.map(r => resample(r, fwd, 2000, 'linear', true)))) };
      }
      const lines = linesOf(f.geometry);
      if (lines.length) return { ...f, geometry: { type: 'MultiLineString', coordinates: lines.flatMap(l => clipLine(densify(l, 1, false), w)).map(l => resample(l, fwd, 2000, 'linear', false)) } };
    }
    return { ...f, geometry: mapPositions(f.geometry, q => {
      const r = inv ? p.inverse(q[0]!, q[1]!) : p.forward(q[0]!, q[1]!);
      if (!r || !Number.isFinite(r[0])) throw new UsageError(`point ${q[0]},${q[1]} is outside the projection`);
      return [...r, ...q.slice(2)];
    }) };
  };
  return { type: 'FeatureCollection', features: fc.features.map(map) };
}

function doOverlay(a: Args): unknown {
  const op = a.pos(0, 'operation');
  if (op === 'buffer') {
    const d = a.number('distance');
    a.finish();
    const r = buffer(allPolygons(readAny(a.pos(1, 'file'))), d);
    return single(polygonGeometry(r), { operation: op, area: area(r) });
  }
  if (op === 'simplify') {
    const m = a.number('area');
    a.finish();
    const fc = readAny(a.pos(1, 'file')), s = simplify(fc.features.map(f => polygonsOf(f.geometry)), m);
    return { type: 'FeatureCollection', features: fc.features.map((f, i) => (s[i]!.length ? { ...f, geometry: polygonGeometry(s[i]!.map(p => p.filter(r => r.length >= 3)).filter(p => p.length)) } : f)) };
  }
  if (!['union', 'intersection', 'difference', 'xor'].includes(op)) throw new UsageError(`unknown operation ${op}`);
  const grid = a.has('grid') ? a.number('grid') : undefined;
  a.finish();
  const r = overlay(allPolygons(readAny(a.pos(1, 'first file'))), allPolygons(readAny(a.pos(2, 'second file'))), op as Op, grid === undefined ? {} : { grid });
  return single(polygonGeometry(r), { operation: op, area: area(r) });
}

function tile(a: Args): unknown {
  const mode = a.pos(0, 'tile mode');
  if (mode === 'build') {
    const out = a.text('out'), maxzoom = a.number('maxzoom', 4);
    a.finish();
    if (!(Number.isInteger(maxzoom) && maxzoom >= 0 && maxzoom <= 8)) throw new UsageError('--maxzoom must be 0 to 8');
    const layers: Record<string, FeatureCollection> = {};
    for (const f of a.positional.slice(1)) layers[f.replace(/^.*\//, '').replace(/\.\w+$/, '')] = readAny(f);
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const c of Object.values(layers)) for (const f of c.features) for (const p of positions(f.geometry)) { x0 = Math.min(x0, p[0]!); x1 = Math.max(x1, p[0]!); y0 = Math.min(y0, p[1]!); y1 = Math.max(y1, p[1]!); }
    if (!(x1 >= x0)) throw new UsageError('nothing to tile');
    const side = Math.max(x1 - x0, y1 - y0) || 1;
    const tiles = buildTiles(layers, { x0, y0, side, maxzoom, layers: Object.fromEntries(Object.keys(layers).map(k => [k, { minzoom: 0, maxzoom }])) });
    const b = writeArchive(tiles, { x0, y0, side, maxzoom, layers: Object.keys(layers) });
    writeFileSync(out, b);
    return { tiles: tiles.length, bytes: b.length };
  }
  const ar = new Archive(readFileSync(a.pos(1, 'archive')));
  if (mode === 'info') { a.finish(); return { tiles: ar.tileCount, directoryEntries: ar.entryCount, metadata: ar.metadata }; }
  if (mode !== 'show') throw new UsageError(`unknown tile mode ${mode}`);
  a.finish();
  const z = a.num(2, 'z'), x = a.num(3, 'x'), y = a.num(4, 'y'), b = ar.tile(z, x, y);
  if (!b) throw new UsageError('no such tile');
  const m = ar.metadata, side = Number(m['side'] ?? 1), ox = Number(m['x0'] ?? 0), oy = Number(m['y0'] ?? 0), s = side / 2 ** z;
  const features: Feature[] = decodeTile(b).flatMap(l => l.features.map(f => {
    const at = (p: readonly number[]): number[] => [ox + (x + p[0]! / l.extent) * s, oy + (y + p[1]! / l.extent) * s];
    const geometry: Geometry = f.kind === 'point' ? { type: 'MultiPoint', coordinates: f.paths.map(p => at(p[0]!)) }
      : f.kind === 'line' ? { type: 'MultiLineString', coordinates: f.paths.map(p => p.map(at)) }
        : polygonGeometry(groupRings(f.paths).map(p => p.map(r => r.map(q => at(q) as [number, number]))));
    return { type: 'Feature' as const, ...(f.id === undefined ? {} : { id: f.id }), properties: { layer: l.name, ...f.properties }, geometry };
  }));
  return { type: 'FeatureCollection', features };
}

/** Lines become edges between equal coordinates. Properties: speed (m/s, default 13.9), oneway, name. */
function networkFrom(fc: FeatureCollection, geographic: boolean): RoadNetwork {
  const id = new Map<string, number>(), x: number[] = [], y: number[] = [], edges: Edge[] = [], g = new Geodesic();
  const node = (p: readonly number[]): number => {
    const k = `${p[0]},${p[1]}`;
    let n = id.get(k);
    if (n === undefined) { n = x.length; id.set(k, n); x.push(p[0]!); y.push(p[1]!); }
    return n;
  };
  for (const f of fc.features) for (const l of linesOf(f.geometry)) for (let i = 0; i + 1 < l.length; i++) {
    const from = node(l[i]!), to = node(l[i + 1]!), p = l[i]!, q = l[i + 1]!;
    const length = geographic ? g.inverse(p[1], p[0], q[1], q[0]).s12 : Math.hypot(p[0] - q[0], p[1] - q[1]);
    const speed = Number(f.properties?.['speed'] ?? 13.9);
    if (!(speed > 0)) throw new UsageError('speed must be positive');
    edges.push({ from, to, length, time: length / speed, kind: 0 });
    if (f.properties?.['oneway'] !== true) edges.push({ from: to, to: from, length, time: length / speed, kind: 0 });
  }
  return new RoadNetwork(x, y, edges);
}

function route(a: Args): unknown {
  const geographic = a.has('geographic');
  const net = a.has('city') ? generateCity(a.number('city'), 40, 30).net : networkFrom(readAny(a.text('network')), geographic);
  if (!net.n) throw new UsageError('the network has no edges');
  const nearest = ([x, y]: [number, number]): number => net.x.reduce((m, _, i) => (Math.hypot(net.x[i]! - x, net.y[i]! - y) < Math.hypot(net.x[m]! - x, net.y[m]! - y) ? i : m), 0);
  const from = nearest(a.pair('from'));
  if (a.has('isochrone')) {
    const s = a.number('isochrone');
    if (geographic) throw new UsageError('isochrone polygons need planar coordinates');
    a.finish();
    const p = isochrone(net, from, s);
    return single(polygonGeometry(p), { seconds: s, area: area(p) });
  }
  const to = nearest(a.pair('to')), engine = a.text('engine', 'dijkstra');
  a.finish();
  const src = net.sources(from), tgt = net.targets(to), g = net.states;
  let r: PathResult;
  if (from === to) r = { cost: 0, path: [], settled: 0 };
  else switch (engine) {
    case 'dijkstra': r = dijkstra(g, src, tgt); break;
    case 'astar': r = astar(g, src, tgt, net.maxSpeed()); break;
    case 'alt': r = new Landmarks(g, 8).query(src, tgt); break;
    case 'ch': r = new ContractionHierarchy(g).query(src, tgt); break;
    case 'crp': r = new CustomisableRoutes(g).query(src, tgt); break;
    default: throw new UsageError(`unknown engine ${engine}`);
  }
  if (from !== to && !r.path.length) throw new UsageError('no route');
  const nodes = [from, ...r.path.map(e => net.edges[e]!.to)];
  return single({ type: 'LineString', coordinates: nodes.length > 1 ? nodes.map(n => [net.x[n]!, net.y[n]!]) : [[net.x[from]!, net.y[from]!], [net.x[from]!, net.y[from]!]] },
    { seconds: r.cost, metres: r.path.reduce((s, e) => s + net.edges[e]!.length, 0), engine, settled: r.settled });
}

function contour(a: Args): unknown {
  let dem: Dem, ox = 0, oy = 0, cx: number, cy: number;
  if (a.has('seed')) {
    const size = a.number('size', 128);
    if (!(Number.isInteger(size) && size >= 16 && size <= 1024)) throw new UsageError('--size must be 16 to 1024');
    dem = syntheticDem(a.number('seed'), size);
    cx = cy = dem.cell; oy = size * dem.cell;
  } else {
    const r = readGeoTiff(readFileSync(a.pos(0, 'DEM')));
    if (r.width < 2 || r.height < 2) throw new UsageError('the DEM is too small');
    dem = { w: r.width, h: r.height, cell: r.cellX, z: Float64Array.from(r.data, v => (r.noData !== undefined && v === r.noData ? -Infinity : v)) };
    if (dem.z.some(v => v === -Infinity)) throw new UsageError('contours across missing values are not supported');
    cx = r.cellX; cy = r.cellY; ox = r.originX; oy = r.originY;
  }
  const step = a.number('interval', 50);
  if (!(step > 0)) throw new UsageError('--interval must be positive');
  if (a.has('dem')) writeFileSync(a.text('dem'), writeGeoTiff({ width: dem.w, height: dem.h, data: Float32Array.from(dem.z), originX: ox, originY: oy, cellX: cx, cellY: cy, epsg: 0, geographic: false }, { packbits: true }));
  a.finish();
  // Samples sit at cell centres.
  return { type: 'FeatureCollection', features: contours(dem, levelRange(dem, step)).map(c => ({
    type: 'Feature', properties: { level: c.level, closed: c.closed },
    geometry: { type: 'LineString', coordinates: (c.closed ? [...c.points, c.points[0]!] : c.points).map(p => [ox + (p[0] + 0.5) * cx, oy - (p[1] + 0.5) * cy]) },
  })) };
}

function main(): void {
  const argv = process.argv.slice(2);
  try {
    const r = run(argv);
    if (r === undefined) return;
    const text = typeof r === 'string' ? r : JSON.stringify(r, null, (r as { type?: string }).type === 'FeatureCollection' ? undefined : 2);
    const i = argv.indexOf('-o');
    if (i >= 0 && argv[i + 1] && argv[0] !== 'tile') writeFileSync(argv[i + 1]!, text + '\n');
    else process.stdout.write(text + '\n');
  } catch (e) {
    const known = e instanceof UsageError || e instanceof FormatError || e instanceof RangeError || e instanceof SyntaxError || (e as NodeJS.ErrnoException).code !== undefined;
    process.stderr.write(known ? `graticula: ${(e as Error).message}\n` : `${(e as Error).stack}\n`);
    process.exitCode = e instanceof UsageError ? 2 : 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) main();
