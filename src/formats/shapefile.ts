import { pointInPolygon } from '../geom/algorithms.js';
import { ringArea, type Pt } from '../geom/types.js';
import { FormatError, positions, type Feature, type FeatureCollection, type Geometry, type Position } from './geojson.js';

export interface ShapefileParts { shp: Uint8Array; shx: Uint8Array; dbf: Uint8Array }

const TYPE: Partial<Record<Geometry['type'], number>> = { Point: 1, MultiPoint: 8, LineString: 3, MultiLineString: 3, Polygon: 5, MultiPolygon: 5 };

function parts(g: Geometry): Position[][] {
  switch (g.type) {
    case 'LineString': return [g.coordinates];
    case 'MultiLineString': return g.coordinates;
    case 'Polygon': return orient([g.coordinates]);
    case 'MultiPolygon': return orient(g.coordinates);
    default: throw new FormatError(`${g.type} has no parts`);
  }
}

/** Shapefile shells run clockwise and holes counter-clockwise. */
function orient(polys: Position[][][]): Position[][] {
  return polys.flatMap(p => p.map((r, i) => (ringArea(r as unknown as Pt[]) < 0 === (i === 0) ? r : [...r].reverse())));
}

/** Write one geometry class per file, as the format requires. Attributes become C or N columns. */
export function writeShapefile(fc: FeatureCollection): ShapefileParts {
  const kinds = new Set(fc.features.flatMap(f => (f.geometry ? [TYPE[f.geometry.type] ?? -1] : [])));
  if (kinds.has(-1)) throw new FormatError('geometry collections cannot go in a shapefile');
  if (kinds.size > 1) throw new FormatError('a shapefile holds one geometry class');
  const kind = [...kinds][0] ?? 1;
  const body: number[][] = fc.features.map(f => record(f.geometry, kind));
  const box = extent(fc.features.map(f => f.geometry));
  const total = 100 + body.reduce((s, r) => s + 8 + r.length, 0);
  const head = (len: number): Uint8Array => {
    const h = new Uint8Array(len), d = new DataView(h.buffer);
    d.setInt32(0, 9994); d.setInt32(24, len / 2); d.setInt32(28, 1000, true); d.setInt32(32, kind, true);
    box.forEach((v, i) => d.setFloat64(36 + 8 * i, v, true));
    return h;
  };
  const shp = head(total), shx = head(100 + 8 * body.length), ds = new DataView(shp.buffer), dx = new DataView(shx.buffer);
  let o = 100;
  body.forEach((r, i) => {
    dx.setInt32(100 + 8 * i, o / 2); dx.setInt32(104 + 8 * i, r.length / 2);
    ds.setInt32(o, i + 1); ds.setInt32(o + 4, r.length / 2);
    shp.set(r, o + 8);
    o += 8 + r.length;
  });
  return { shp, shx, dbf: writeDbf(fc.features.map(f => f.properties ?? {})) };
}

function extent(gs: (Geometry | null)[]): [number, number, number, number] {
  const b: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const g of gs) for (const p of positions(g)) {
    b[0] = Math.min(b[0], p[0]!); b[1] = Math.min(b[1], p[1]!); b[2] = Math.max(b[2], p[0]!); b[3] = Math.max(b[3], p[1]!);
  }
  return b[0] === Infinity ? [0, 0, 0, 0] : b;
}

function record(g: Geometry | null, kind: number): number[] {
  if (!g) return [0, 0, 0, 0];
  const bytes: number[] = [];
  const scratch = new DataView(new ArrayBuffer(8));
  const i32 = (v: number): void => { scratch.setInt32(0, v, true); for (let i = 0; i < 4; i++) bytes.push(scratch.getUint8(i)); };
  const f64 = (v: number): void => { scratch.setFloat64(0, v, true); for (let i = 0; i < 8; i++) bytes.push(scratch.getUint8(i)); };
  i32(kind);
  if (g.type === 'Point') { f64(g.coordinates[0]!); f64(g.coordinates[1]!); return bytes; }
  extent([g]).forEach(f64);
  if (g.type === 'MultiPoint') {
    i32(g.coordinates.length);
    g.coordinates.forEach(p => { f64(p[0]!); f64(p[1]!); });
    return bytes;
  }
  const ps = parts(g);
  i32(ps.length); i32(ps.reduce((s, p) => s + p.length, 0));
  let at = 0;
  for (const p of ps) { i32(at); at += p.length; }
  for (const p of ps) for (const q of p) { f64(q[0]!); f64(q[1]!); }
  return bytes;
}

function writeDbf(rows: Record<string, unknown>[]): Uint8Array {
  const keys = [...new Set(rows.flatMap(r => Object.keys(r)))];
  const enc = new TextEncoder(), used = new Set<string>();
  const cols = keys.map(k => {
    let name = k.replace(/[^\x20-\x7e]/g, '_').slice(0, 10) || 'F';
    for (let i = 1; used.has(name); i++) name = `${name.slice(0, 10 - String(i).length)}${i}`;
    used.add(name);
    const vals = rows.map(r => r[k]).filter(v => v !== undefined && v !== null);
    const num = vals.length > 0 && vals.every(v => typeof v === 'number' && Number.isFinite(v) && num2(v).length <= 20);
    const text = (v: unknown): string => (v === undefined || v === null ? '' : num ? num2(v as number) : typeof v === 'object' ? JSON.stringify(v) : String(v));
    const bytes = rows.map(r => clipUtf8(enc.encode(text(r[k])), 254));
    const width = Math.max(1, ...bytes.map(b => b.length));
    const dec = num ? Math.max(0, ...rows.map(r => (text(r[k]).split('.')[1] ?? '').length)) : 0;
    return { name, num, bytes, width: num ? Math.max(width, dec + 2) : width, dec };
  });
  if (!cols.length) cols.push({ name: 'FID', num: true, bytes: rows.map((_, i) => enc.encode(String(i))), width: 10, dec: 0 });
  const rec = 1 + cols.reduce((s, c) => s + c.width, 0), head = 33 + 32 * cols.length;
  const out = new Uint8Array(head + rec * rows.length + 1).fill(32), d = new DataView(out.buffer);
  out.fill(0, 0, head);
  out[0] = 3; out[1] = 126; out[2] = 1; out[3] = 1;
  d.setUint32(4, rows.length, true); d.setUint16(8, head, true); d.setUint16(10, rec, true);
  cols.forEach((c, i) => {
    const o = 32 + 32 * i;
    out.set(enc.encode(c.name), o);
    out[o + 11] = c.num ? 78 : 67; out[o + 16] = c.width; out[o + 17] = c.dec;
  });
  out[head - 1] = 13;
  rows.forEach((_, r) => {
    let o = head + rec * r + 1;
    for (const c of cols) { const b = c.bytes[r]!; out.set(b, c.num ? o + c.width - b.length : o); o += c.width; }
  });
  out[out.length - 1] = 26;
  return out;
}

/** Plain decimal notation, as DBF numbers require. */
function num2(v: number): string {
  const s = String(v);
  return s.includes('e') ? v.toFixed(15).replace(/\.?0+$/, '') : s;
}

/** Cut at a character boundary. */
function clipUtf8(b: Uint8Array, n: number): Uint8Array {
  if (b.length <= n) return b;
  while (n > 0 && (b[n]! & 0xc0) === 0x80) n--;
  return b.slice(0, n);
}

function readDbf(b: Uint8Array): Record<string, unknown>[] {
  if (b.length < 33) throw new FormatError('DBF is too short');
  const d = new DataView(b.buffer, b.byteOffset, b.byteLength), n = d.getUint32(4, true), head = d.getUint16(8, true), rec = d.getUint16(10, true);
  const dec = new TextDecoder();
  const cols: { name: string; type: string; width: number }[] = [];
  let w = 1;
  for (let o = 32; o + 32 <= Math.min(head, b.length) && b[o] !== 13; o += 32) {
    const z = b.subarray(o, o + 11), e = z.indexOf(0);
    cols.push({ name: dec.decode(z.subarray(0, e < 0 ? 11 : e)), type: String.fromCharCode(b[o + 11]!), width: b[o + 16]! });
    w += b[o + 16]!;
  }
  if (rec < w || head + n * rec > b.length) throw new FormatError('DBF header does not match its size');
  const rows: Record<string, unknown>[] = [];
  for (let r = 0; r < n; r++) {
    let o = head + r * rec + 1;
    const row: Record<string, unknown> = {};
    for (const c of cols) {
      const raw = dec.decode(b.subarray(o, o + c.width)).replace(/\0/g, '').trim();
      o += c.width;
      if (c.type === 'N' || c.type === 'F') row[c.name] = raw === '' ? null : Number(raw);
      else row[c.name] = raw === '' ? null : raw;
    }
    rows.push(row);
  }
  return rows;
}

export function readShapefile(shp: Uint8Array, dbf?: Uint8Array): FeatureCollection {
  if (shp.length < 100) throw new FormatError('SHP is too short');
  const d = new DataView(shp.buffer, shp.byteOffset, shp.byteLength);
  if (d.getInt32(0) !== 9994) throw new FormatError('not a shapefile');
  const rows = dbf ? readDbf(dbf) : [];
  const features: Feature[] = [];
  for (let o = 100; o + 8 <= shp.length;) {
    const len = d.getInt32(o + 4) * 2;
    if (len < 4 || o + 8 + len > shp.length) throw new FormatError('SHP record runs past the end');
    features.push({ type: 'Feature', geometry: shape(d, o + 8, len), properties: rows[features.length] ?? null });
    o += 8 + len;
  }
  return { type: 'FeatureCollection', features };
}

function shape(d: DataView, o: number, len: number): Geometry | null {
  const t = d.getInt32(o, true), need = (n: number): void => { if (n > len) throw new FormatError('SHP record is too short'); };
  if (t === 0) return null;
  const pt = (at: number): Position => [d.getFloat64(at, true), d.getFloat64(at + 8, true)];
  if (t === 1 || t === 11 || t === 21) { need(20); return { type: 'Point', coordinates: pt(o + 4) }; }
  if (t === 8 || t === 18 || t === 28) {
    need(40);
    const n = d.getInt32(o + 36, true);
    if (n < 0) throw new FormatError('negative count');
    need(40 + 16 * n);
    return { type: 'MultiPoint', coordinates: Array.from({ length: n }, (_, i) => pt(o + 40 + 16 * i)) };
  }
  if (![3, 5, 13, 15, 23, 25].includes(t)) throw new FormatError(`unsupported shape type ${t}`);
  need(44);
  const np = d.getInt32(o + 36, true), n = d.getInt32(o + 40, true);
  if (np < 0 || n < 0) throw new FormatError('negative count');
  need(44 + 4 * np + 16 * n);
  const starts = Array.from({ length: np }, (_, i) => d.getInt32(o + 44 + 4 * i, true));
  const rings = starts.map((s, i) => {
    const e = starts[i + 1] ?? n;
    if (s < 0 || e < s || e > n) throw new FormatError('bad part index');
    return Array.from({ length: e - s }, (_, k) => pt(o + 44 + 4 * np + 16 * (s + k)));
  }).filter(r => r.length);
  if (t % 10 === 3) return rings.length === 1 ? { type: 'LineString', coordinates: rings[0]! } : { type: 'MultiLineString', coordinates: rings };
  const shells = rings.filter(r => ringArea(r as unknown as Pt[]) <= 0).map(r => [r]);
  for (const h of rings.filter(r => ringArea(r as unknown as Pt[]) > 0)) {
    const s = shells.filter(p => pointInPolygon([p[0]! as unknown as Pt[]], h[0]![0]!, h[0]![1]!) >= 0)
      .sort((a, b) => Math.abs(ringArea(a[0]! as unknown as Pt[])) - Math.abs(ringArea(b[0]! as unknown as Pt[])))[0];
    if (s) s.push(h); else shells.push([h]);
  }
  return shells.length === 1 ? { type: 'Polygon', coordinates: shells[0]! } : { type: 'MultiPolygon', coordinates: shells };
}
