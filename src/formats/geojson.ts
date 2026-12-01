import type { MultiPolygon, Pt } from '../geom/types.js';
import { ringArea } from '../geom/types.js';

export type Position = number[];
export type Geometry =
  | { type: 'Point'; coordinates: Position }
  | { type: 'MultiPoint' | 'LineString'; coordinates: Position[] }
  | { type: 'MultiLineString' | 'Polygon'; coordinates: Position[][] }
  | { type: 'MultiPolygon'; coordinates: Position[][][] }
  | { type: 'GeometryCollection'; geometries: Geometry[] };

export interface Feature {
  type: 'Feature'; id?: string | number; geometry: Geometry | null; properties: Record<string, unknown> | null;
}
export interface FeatureCollection { type: 'FeatureCollection'; features: Feature[] }

export class FormatError extends Error { override readonly name = 'FormatError'; }

const DEPTH: Record<string, number> = { Point: 0, MultiPoint: 1, LineString: 1, MultiLineString: 2, Polygon: 2, MultiPolygon: 3 };

function checkCoords(v: unknown, depth: number, path: string): void {
  if (!Array.isArray(v)) throw new FormatError(`${path}: expected an array`);
  if (depth === 0) {
    if (v.length < 2) throw new FormatError(`${path}: a position needs at least two numbers`);
    v.forEach((x, i) => { if (typeof x !== 'number' || !Number.isFinite(x)) throw new FormatError(`${path}[${i}]: not a finite number`); });
    return;
  }
  v.forEach((x, i) => checkCoords(x, depth - 1, `${path}[${i}]`));
}

function checkGeometry(g: unknown, path: string, nest = 0): asserts g is Geometry {
  if (typeof g !== 'object' || g === null) throw new FormatError(`${path}: expected a geometry`);
  const o = g as Record<string, unknown>, t = String(o['type']);
  if (t === 'GeometryCollection') {
    if (nest > 16) throw new FormatError(`${path}: collections nested too deeply`);
    if (!Array.isArray(o['geometries'])) throw new FormatError(`${path}.geometries: expected an array`);
    o['geometries'].forEach((x, i) => checkGeometry(x, `${path}.geometries[${i}]`, nest + 1));
    return;
  }
  const d = Object.hasOwn(DEPTH, t) ? DEPTH[t]! : -1;
  if (d < 0) throw new FormatError(`${path}: unknown geometry type ${t}`);
  checkCoords(o['coordinates'], d, `${path}.coordinates`);
  const lines = t === 'LineString' ? [o['coordinates']] : t === 'MultiLineString' ? o['coordinates'] : [];
  for (const l of lines as unknown[][]) if (l.length < 2) throw new FormatError(`${path}: a line needs two positions`);
  const rings = t === 'Polygon' ? o['coordinates'] : t === 'MultiPolygon' ? (o['coordinates'] as unknown[][]).flat() : [];
  for (const r of rings as Position[][]) {
    const a = r[0], b = r[r.length - 1];
    if (r.length < 4 || !a || !b || a[0] !== b[0] || a[1] !== b[1]) throw new FormatError(`${path}: a ring needs four positions and must close`);
  }
}

/** Parse and validate; anything GeoJSON becomes a FeatureCollection. */
export function parseGeoJson(text: string): FeatureCollection {
  let v: unknown;
  try { v = JSON.parse(text); } catch (e) { throw new FormatError(`not JSON: ${(e as Error).message}`); }
  return toCollection(v);
}

function toCollection(v: unknown): FeatureCollection {
  if (typeof v !== 'object' || v === null) throw new FormatError('expected a GeoJSON object');
  const o = v as Record<string, unknown>;
  const feature = (f: unknown, path: string): Feature => {
    if (typeof f !== 'object' || f === null || (f as Feature).type !== 'Feature') throw new FormatError(`${path}: expected a Feature`);
    const x = f as Feature, p = x.properties ?? null;
    if (x.geometry !== null) checkGeometry(x.geometry, `${path}.geometry`);
    if (p !== null && (typeof p !== 'object' || Array.isArray(p))) throw new FormatError(`${path}.properties: expected an object`);
    const out: Feature = { type: 'Feature', geometry: x.geometry, properties: p };
    if (x.id !== undefined) {
      if (typeof x.id !== 'string' && typeof x.id !== 'number') throw new FormatError(`${path}.id: expected a string or number`);
      out.id = x.id;
    }
    return out;
  };
  if (o['type'] === 'FeatureCollection') {
    if (!Array.isArray(o['features'])) throw new FormatError('features: expected an array');
    return { type: 'FeatureCollection', features: o['features'].map((f, i) => feature(f, `features[${i}]`)) };
  }
  if (o['type'] === 'Feature') return { type: 'FeatureCollection', features: [feature(v, 'feature')] };
  checkGeometry(v, 'geometry');
  return { type: 'FeatureCollection', features: [{ type: 'Feature', geometry: v, properties: null }] };
}

/** All polygons of a geometry as open rings. */
export function polygonsOf(g: Geometry | null): MultiPolygon {
  if (!g) return [];
  const ring = (r: Position[]): Pt[] => r.slice(0, -1).map(p => [p[0]!, p[1]!]);
  switch (g.type) {
    case 'Polygon': return g.coordinates.length ? [g.coordinates.map(ring)] : [];
    case 'MultiPolygon': return g.coordinates.map(p => p.map(ring));
    case 'GeometryCollection': return g.geometries.flatMap(polygonsOf);
    default: return [];
  }
}

export function linesOf(g: Geometry | null): Pt[][] {
  if (!g) return [];
  const line = (r: Position[]): Pt[] => r.map(p => [p[0]!, p[1]!]);
  switch (g.type) {
    case 'LineString': return [line(g.coordinates)];
    case 'MultiLineString': return g.coordinates.map(line);
    case 'GeometryCollection': return g.geometries.flatMap(linesOf);
    default: return [];
  }
}

/** RFC 7946 geometry: closed rings, shells counter-clockwise. */
export function polygonGeometry(mp: MultiPolygon): Geometry {
  const ring = (r: readonly Pt[], shell: boolean): Position[] => {
    const o = ringArea(r) > 0 === shell ? [...r] : [...r].reverse();
    return [...o, o[0]!].map(p => [p[0], p[1]]);
  };
  const c = mp.map(p => p.map((r, i) => ring(r, i === 0)));
  return c.length === 1 ? { type: 'Polygon', coordinates: c[0]! } : { type: 'MultiPolygon', coordinates: c };
}

/** Apply a function to every position. */
export function mapPositions(g: Geometry, f: (p: Position) => Position): Geometry {
  switch (g.type) {
    case 'Point': return { type: g.type, coordinates: f(g.coordinates) };
    case 'MultiPoint': case 'LineString': return { type: g.type, coordinates: g.coordinates.map(f) };
    case 'MultiLineString': case 'Polygon': return { type: g.type, coordinates: g.coordinates.map(r => r.map(f)) };
    case 'MultiPolygon': return { type: g.type, coordinates: g.coordinates.map(p => p.map(r => r.map(f))) };
    case 'GeometryCollection': return { type: g.type, geometries: g.geometries.map(x => mapPositions(x, f)) };
  }
}

export function* positions(g: Geometry | null): Generator<Position> {
  if (!g) return;
  switch (g.type) {
    case 'Point': yield g.coordinates; break;
    case 'MultiPoint': case 'LineString': yield* g.coordinates; break;
    case 'MultiLineString': case 'Polygon': for (const r of g.coordinates) yield* r; break;
    case 'MultiPolygon': for (const p of g.coordinates) for (const r of p) yield* r; break;
    case 'GeometryCollection': for (const x of g.geometries) yield* positions(x);
  }
}
