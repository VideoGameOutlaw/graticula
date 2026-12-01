import { buildTopology, ringFromArcs } from '../geom/topology.js';
import type { Pt } from '../geom/types.js';
import { FormatError, polygonGeometry, polygonsOf, type Feature, type FeatureCollection, type Geometry } from './geojson.js';

export interface TopoDoc {
  type: 'Topology';
  transform: { scale: [number, number]; translate: [number, number] };
  arcs: number[][][];
  objects: Record<string, { type: 'GeometryCollection'; geometries: {
    type: 'MultiPolygon'; id?: string | number; arcs: number[][][]; properties: Record<string, unknown> | null;
  }[] }>;
}

const areal = (g: Geometry): boolean => g.type === 'Polygon' || g.type === 'MultiPolygon' || (g.type === 'GeometryCollection' && g.geometries.every(areal));

/** Quantised, delta-coded shared arcs for the polygons of a collection (TopoJSON layout). */
export function encodeTopology(fc: FeatureCollection, name = 'layer', quant = 1e6): TopoDoc {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const polys = fc.features.map(f => {
    if (f.geometry && !areal(f.geometry)) throw new FormatError(`topologies hold polygons only, not ${f.geometry.type}`);
    return polygonsOf(f.geometry);
  });
  for (const o of polys) for (const p of o) for (const r of p) for (const [x, y] of r) {
    x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
  }
  if (!(x1 >= x0)) { x0 = y0 = 0; x1 = y1 = 1; }
  const sx = (x1 - x0) / (quant - 1) || 1, sy = (y1 - y0) / (quant - 1) || 1;
  const q = polys.map(o => o.map(p => p.map(r => {
    const pts = r.map(v => [Math.round((v[0] - x0) / sx), Math.round((v[1] - y0) / sy)] as Pt);
    return pts.filter((v, i) => { const w = pts[(i + pts.length - 1) % pts.length]!; return pts.length === 1 || v[0] !== w[0] || v[1] !== w[1]; });
  }).filter(r => r.length >= 3)).filter(p => p.length));
  const t = buildTopology(q);
  return {
    type: 'Topology', transform: { scale: [sx, sy], translate: [x0, y0] },
    arcs: t.arcs.map(a => a.map((p, i) => (i ? [p[0] - a[i - 1]![0], p[1] - a[i - 1]![1]] : [p[0], p[1]]))),
    objects: { [name]: { type: 'GeometryCollection', geometries: t.objects.map((o, i) => ({ type: 'MultiPolygon', ...(fc.features[i]!.id === undefined ? {} : { id: fc.features[i]!.id }), arcs: o, properties: fc.features[i]!.properties })) } },
  };
}

/** Reads polygon layers. The transform is optional, as in the TopoJSON specification; without it arcs hold plain positions. */
export function decodeTopology(doc: unknown): FeatureCollection {
  const bad = (why: string): never => { throw new FormatError(`topology: ${why}`); };
  const list = (v: unknown, what: string): unknown[] => (Array.isArray(v) ? v : bad(`${what} must be an array`));
  const pair = (v: unknown, what: string): Pt => {
    const p = list(v, what);
    if (p.length < 2 || !Number.isFinite(p[0]) || !Number.isFinite(p[1])) bad(`${what} must hold two numbers`);
    return [p[0] as number, p[1] as number];
  };
  const d = doc as Partial<Record<keyof TopoDoc, unknown>> | null;
  if (d?.type !== 'Topology' || !Array.isArray(d.arcs)) throw new FormatError('not a topology');
  const t = d.transform as Record<string, unknown> | null | undefined;
  const scale = t ? pair(t['scale'], 'transform.scale') : null, translate = t ? pair(t['translate'], 'transform.translate') : null;
  const arcs = d.arcs.map((a: unknown, k) => {
    let x = 0, y = 0;
    return list(a, `arc ${k}`).map(q => {
      const p = pair(q, `arc ${k}`);
      if (!scale || !translate) return p;
      x += p[0]; y += p[1];
      return [x * scale[0] + translate[0], y * scale[1] + translate[1]] as Pt;
    });
  });
  const ring = (r: unknown): Pt[] => {
    const out = ringFromArcs({ arcs, objects: [] }, list(r, 'a ring').map(arcNo));
    return out.length >= 3 ? out : bad('a ring needs three points');
  };
  const arcNo = (i: unknown): number => {
    if (typeof i !== 'number' || !Number.isInteger(i) || (i < 0 ? ~i : i) >= arcs.length) throw new FormatError(`arc ${String(i)} does not exist`);
    return i;
  };
  const polygon = (p: unknown): Pt[][] => list(p, 'a polygon').map(ring);
  const features = (g: unknown, depth: number): Feature[] => {
    if (typeof g !== 'object' || g === null) bad('an object is not a geometry');
    const o = g as Record<string, unknown>;
    if (o['type'] === 'GeometryCollection') return depth > 16 ? bad('collections nested too deeply') : list(o['geometries'], 'geometries').flatMap(x => features(x, depth + 1));
    const p = o['properties'] ?? null, id = o['id'];
    if (p !== null && (typeof p !== 'object' || Array.isArray(p))) bad('properties must be an object');
    const base = { type: 'Feature' as const, properties: p as Feature['properties'], ...(typeof id === 'string' || typeof id === 'number' ? { id } : {}) };
    if (o['type'] === null || o['type'] === undefined) return [{ ...base, geometry: null }];
    const mp = o['type'] === 'Polygon' ? [polygon(o['arcs'])] : o['type'] === 'MultiPolygon' ? list(o['arcs'], 'arcs').map(polygon) : bad(`${String(o['type'])} objects are not supported; only polygons are`);
    return [{ ...base, geometry: polygonGeometry(mp) }];
  };
  if (typeof d.objects !== 'object' || d.objects === null) bad('objects are missing');
  return { type: 'FeatureCollection', features: Object.values(d.objects as object).flatMap(o => features(o, 0)) };
}
