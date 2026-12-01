import { linesOf, polygonsOf, type FeatureCollection } from '../formats/geojson.js';
import { encodeTile, type TileFeature, type TileLayer, type Value } from '../formats/mvt.js';
import type { ArchiveInput } from '../formats/archive.js';
import { opPredicate, overlayGrid } from '../geom/overlay.js';
import { simplify, simplifyLine } from '../geom/topology.js';
import { ringArea, type MultiPolygon, type Pt } from '../geom/types.js';
import { clipSegmentToBox } from './clipbox.js';

export interface LayerSpec {
  minzoom: number; maxzoom: number;
  /** Feature ids start at this base so that ids are unique across layers. */
  filter?: (props: Record<string, unknown>, z: number) => boolean;
}

export interface TilerOptions {
  /** Square the tile pyramid covers: x0, y0 and side, with y growing downwards. */
  x0: number; y0: number; side: number;
  maxzoom: number; extent?: number; buffer?: number;
  layers: Record<string, LayerSpec>;
}

interface Item { id: number; kind: 'point' | 'line' | 'polygon'; props: Record<string, Value>; polys: MultiPolygon; lines: Pt[][]; points: Pt[] }
interface Work { name: string; items: Item[] }

function values(p: Record<string, unknown> | null): Record<string, Value> {
  const o: Record<string, Value> = {};
  for (const [k, v] of Object.entries(p ?? {})) {
    if (typeof v === 'string' || typeof v === 'boolean') o[k] = v;
    else if (typeof v === 'number' && Number.isFinite(v)) o[k] = v;
  }
  return o;
}

/**
 * Cut layers into a pyramid of vector tiles. At every zoom, polygons are simplified as one coverage (so neighbours
 * stay flush), then clipped by the exact overlay on that zoom's integer grid, halving down the quadtree.
 */
export function buildTiles(layers: Record<string, FeatureCollection>, o: TilerOptions): ArchiveInput[] {
  const extent = o.extent ?? 4096, buffer = o.buffer ?? 64, out: ArchiveInput[] = [];
  let base = 0;
  const source: { name: string; spec: LayerSpec; items: Item[]; raw: Record<string, unknown>[] }[] = [];
  for (const [name, c] of Object.entries(layers)) {
    const spec = o.layers[name];
    if (!spec) continue;
    const items = c.features.flatMap((f, i): Item[] => {
      if (!f.geometry) return [];
      const polys = polygonsOf(f.geometry), lines = linesOf(f.geometry);
      const points: Pt[] = f.geometry.type === 'Point' ? [[f.geometry.coordinates[0]!, f.geometry.coordinates[1]!]]
        : f.geometry.type === 'MultiPoint' ? f.geometry.coordinates.map(p => [p[0]!, p[1]!]) : [];
      const kind = polys.length ? 'polygon' : lines.length ? 'line' : 'point';
      return [{ id: base + i + 1, kind, props: values(f.properties), polys, lines, points }];
    });
    source.push({ name, spec, items, raw: c.features.filter(f => f.geometry).map(f => f.properties ?? {}) });
    base += c.features.length;
  }
  for (let z = 0; z <= o.maxzoom; z++) {
    const n = 2 ** z, unit = o.side / (n * extent), tol = z === o.maxzoom ? 2 : 5;
    const q = (p: Pt): Pt => [Math.round((p[0] - o.x0) / unit), Math.round((p[1] - o.y0) / unit)];
    const work: Work[] = [];
    for (const s of source) {
      if (z < s.spec.minzoom || z > s.spec.maxzoom) continue;
      const picked = s.items.filter((_, i) => !s.spec.filter || s.spec.filter(s.raw[i]!, z));
      const areas = picked.filter(i => i.kind === 'polygon');
      // Snap first: equal vertices stay equal, and the overlay removes whatever the grid collapsed.
      const snapped = areas.map(i => i.polys.map(p => p.map(r => dedupe(r.map(q)))));
      const thin = simplify(snapped.map(m => m.map(p => p.filter(r => r.length > 2)).filter(p => p.length)), tol * tol * 8);
      const items: Item[] = areas.map((i, k) => ({ ...i, polys: thin[k]!.filter(p => p.length) }));
      for (const i of picked) {
        if (i.kind === 'line') items.push({ ...i, lines: i.lines.map(l => simplifyLine(dedupe(l.map(q), false), tol)).filter(l => l.length > 1) });
        else if (i.kind === 'point') items.push({ ...i, points: i.points.map(q) });
      }
      work.push({ name: s.name, items });
    }
    descend(work, 0, 0, 0, z, extent, buffer, (x, y, w) => {
      const tile: TileLayer[] = [];
      for (const l of w) {
        const features = l.items.flatMap(i => feature(i, x * extent, y * extent, extent, buffer));
        if (features.length) tile.push({ name: l.name, extent, features });
      }
      if (tile.length) out.push({ z, x, y, data: encodeTile(tile) });
    });
  }
  return out;
}

function dedupe(r: readonly Pt[], closed = true): Pt[] {
  return r.filter((p, i) => { const a = i ? r[i - 1]! : closed ? r[r.length - 1]! : null; return !a || r.length === 1 || a[0] !== p[0] || a[1] !== p[1]; });
}

function descend(work: Work[], x: number, y: number, z: number, target: number, extent: number, buffer: number,
  leaf: (x: number, y: number, w: Work[]) => void): void {
  if (!work.some(w => w.items.length)) return;
  if (z === target) { leaf(x, y, work); return; }
  const half = extent * 2 ** (target - z - 1);
  for (const [cx, cy] of [[2 * x, 2 * y], [2 * x + 1, 2 * y], [2 * x, 2 * y + 1], [2 * x + 1, 2 * y + 1]] as const) {
    const box = { x0: cx * half - buffer, y0: cy * half - buffer, x1: (cx + 1) * half + buffer, y1: (cy + 1) * half + buffer };
    descend(work.map(w => ({ name: w.name, items: w.items.flatMap(i => cut(i, box)) })), cx, cy, z + 1, target, extent, buffer, leaf);
  }
}

interface Box { x0: number; y0: number; x1: number; y1: number }

function cut(i: Item, b: Box): Item[] {
  if (i.kind === 'point') {
    const points = i.points.filter(p => p[0] >= b.x0 && p[0] < b.x1 && p[1] >= b.y0 && p[1] < b.y1);
    return points.length ? [{ ...i, points }] : [];
  }
  if (i.kind === 'line') {
    const lines = i.lines.flatMap(l => clipSegmentToBox(l, b));
    return lines.length ? [{ ...i, lines }] : [];
  }
  let inside = true, out = true;
  for (const p of i.polys) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const v of p[0]!) { x0 = Math.min(x0, v[0]); x1 = Math.max(x1, v[0]); y0 = Math.min(y0, v[1]); y1 = Math.max(y1, v[1]); }
    if (x0 < b.x0 || y0 < b.y0 || x1 > b.x1 || y1 > b.y1) inside = false;
    if (x1 >= b.x0 && x0 <= b.x1 && y1 >= b.y0 && y0 <= b.y1) out = false;
  }
  if (out) return [];
  if (inside) return [i];
  const frame: Pt[] = [[b.x0, b.y0], [b.x1, b.y0], [b.x1, b.y1], [b.x0, b.y1]];
  const polys = overlayGrid(i.polys.flat(), [frame], opPredicate('intersection', 'evenodd')).polygons;
  return polys.length ? [{ ...i, polys }] : [];
}

function feature(i: Item, ox: number, oy: number, extent: number, buffer: number): TileFeature[] {
  const t = (p: Pt): Pt => [Math.round(p[0]) - ox, Math.round(p[1]) - oy];
  const f = { id: i.id, kind: i.kind, properties: i.props };
  if (i.kind === 'point') return [{ ...f, paths: i.points.map(p => [t(p)]) }];
  if (i.kind === 'line') {
    const box = { x0: ox - buffer, y0: oy - buffer, x1: ox + extent + buffer, y1: oy + extent + buffer };
    const paths = i.lines.flatMap(l => clipSegmentToBox(l, box)).map(l => dedupe(l.map(t), false)).filter(l => l.length > 1);
    return paths.length ? [{ ...f, paths }] : [];
  }
  const frame: Pt[] = [[ox - buffer, oy - buffer], [ox + extent + buffer, oy - buffer], [ox + extent + buffer, oy + extent + buffer], [ox - buffer, oy + extent + buffer]];
  const polys = overlayGrid(i.polys.flat(), [frame], opPredicate('intersection', 'evenodd')).polygons;
  const paths = polys.filter(p => Math.abs(ringArea(p[0]!)) > 8).flatMap(p => p.map(r => r.map(t)));
  return paths.length ? [{ ...f, paths }] : [];
}
