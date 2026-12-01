import { FormatError, type Geometry, type Position } from './geojson.js';

const NAMES: Record<string, Exclude<Geometry['type'], 'GeometryCollection'>> = {
  POINT: 'Point', LINESTRING: 'LineString', POLYGON: 'Polygon', MULTIPOINT: 'MultiPoint',
  MULTILINESTRING: 'MultiLineString', MULTIPOLYGON: 'MultiPolygon',
};
const LEVEL: Record<string, number> = { Point: 0, LineString: 1, MultiPoint: 1, Polygon: 2, MultiLineString: 2, MultiPolygon: 3 };

export function parseWkt(src: string): Geometry {
  let i = 0;
  const fail = (m: string): never => { throw new FormatError(`WKT at ${i}: ${m}`); };
  const ws = (): void => { while (i < src.length && /\s/.test(src[i]!)) i++; };
  const word = (): string => {
    ws();
    const m = /^[A-Za-z]+/.exec(src.slice(i, i + 24));
    if (!m) return '';
    i += m[0].length;
    return m[0].toUpperCase();
  };
  const eat = (c: string): void => { ws(); if (src[i] !== c) fail(`expected ${c}`); i++; };
  const peek = (): string => { ws(); return src[i] ?? ''; };
  const num = (): number => {
    ws();
    const m = /^[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?/.exec(src.slice(i, i + 64));
    if (!m) return fail('expected a number');
    i += m[0].length;
    return Number(m[0]);
  };
  const position = (): Position => {
    const p = [num(), num()];
    while (/[-+.\d]/.test(peek())) { p.push(num()); if (p.length > 4) fail('too many ordinates'); }
    return p;
  };
  const list = <T>(item: () => T): T[] => {
    eat('(');
    const out = [item()];
    while (peek() === ',') { i++; out.push(item()); }
    eat(')');
    return out;
  };
  const empty = (): boolean => {
    const at = i;
    if (word() === 'EMPTY') return true;
    i = at;
    return false;
  };
  const geometry = (nest: number): Geometry => {
    const at = i, w = word();
    if (w === 'GEOMETRYCOLLECTION') {
      if (nest > 16) fail('collections nested too deeply');
      return { type: 'GeometryCollection', geometries: empty() ? [] : list(() => geometry(nest + 1)) };
    }
    if (!Object.hasOwn(NAMES, w)) { i = at; return fail('unknown geometry'); }
    const t = NAMES[w]!;
    const flag = i, f = word();
    if (f !== 'Z' && f !== 'M' && f !== 'ZM') i = flag;
    if (empty()) return t === 'Point' ? fail('empty points are not supported') : ({ type: t, coordinates: [] } as Geometry);
    const coords = (l: number): unknown => (l === 0 ? position() : list(() => coords(l - 1)));
    if (t === 'Point') { eat('('); const p = position(); eat(')'); return { type: t, coordinates: p }; }
    if (t === 'MultiPoint') return { type: t, coordinates: list(() => { if (peek() !== '(') return position(); i++; const p = position(); eat(')'); return p; }) };
    return { type: t, coordinates: coords(LEVEL[t]!) } as Geometry;
  };
  const g = geometry(0);
  ws();
  if (i < src.length) fail('trailing text');
  return g;
}

export function writeWkt(g: Geometry): string {
  if (g.type === 'GeometryCollection') return g.geometries.length ? `GEOMETRYCOLLECTION (${g.geometries.map(writeWkt).join(', ')})` : 'GEOMETRYCOLLECTION EMPTY';
  const name = g.type.toUpperCase();
  if (g.type === 'Point') return `POINT (${g.coordinates.join(' ')})`;
  if (!g.coordinates.length) return `${name} EMPTY`;
  const f = (c: unknown, l: number): string => (l === 0 ? (c as Position).join(' ') : `(${(c as unknown[]).map(x => f(x, l - 1)).join(', ')})`);
  return `${name} ${f(g.coordinates, LEVEL[g.type]!)}`;
}

const CODES: Geometry['type'][] = ['Point', 'LineString', 'Polygon', 'MultiPoint', 'MultiLineString', 'MultiPolygon', 'GeometryCollection'];

export function writeWkb(g: Geometry): Uint8Array {
  let buf = new Uint8Array(256), dv = new DataView(buf.buffer), n = 0;
  const room = (k: number): void => {
    if (n + k <= buf.length) return;
    const b = new Uint8Array(Math.max(buf.length * 2, n + k));
    b.set(buf);
    buf = b; dv = new DataView(b.buffer);
  };
  const u32 = (v: number): void => { room(4); dv.setUint32(n, v, true); n += 4; };
  const f64 = (v: number): void => { room(8); dv.setFloat64(n, v, true); n += 8; };
  const geom = (x: Geometry): void => {
    const z = x.type !== 'GeometryCollection' && first(x.coordinates).length >= 3;
    room(1); buf[n++] = 1;
    u32(CODES.indexOf(x.type) + 1 + (z ? 1000 : 0));
    const pos = (p: Position): void => { f64(p[0]!); f64(p[1]!); if (z) f64(p[2] ?? 0); };
    const seq = (s: Position[]): void => { u32(s.length); s.forEach(pos); };
    switch (x.type) {
      case 'Point': pos(x.coordinates); break;
      case 'LineString': seq(x.coordinates); break;
      case 'Polygon': u32(x.coordinates.length); x.coordinates.forEach(seq); break;
      case 'MultiPoint': u32(x.coordinates.length); x.coordinates.forEach(c => geom({ type: 'Point', coordinates: c })); break;
      case 'MultiLineString': u32(x.coordinates.length); x.coordinates.forEach(c => geom({ type: 'LineString', coordinates: c })); break;
      case 'MultiPolygon': u32(x.coordinates.length); x.coordinates.forEach(c => geom({ type: 'Polygon', coordinates: c })); break;
      case 'GeometryCollection': u32(x.geometries.length); x.geometries.forEach(geom);
    }
  };
  geom(g);
  return buf.slice(0, n);
}

function first(c: unknown): Position {
  while (Array.isArray(c) && Array.isArray(c[0])) c = c[0];
  return c as Position;
}

/** Reads ISO WKB in either byte order, with optional Z, M or ZM, and EWKB flags (the SRID is skipped). */
export function parseWkb(b: Uint8Array): Geometry {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let o = 0;
  const need = (k: number): void => { if (o + k > b.length) throw new FormatError('WKB ends early'); };
  const geom = (nest: number): Geometry => {
    if (nest > 16) throw new FormatError('WKB nested too deeply');
    need(5);
    const bo = dv.getUint8(o++);
    if (bo > 1) throw new FormatError('bad WKB byte order');
    const le = bo === 1;
    const u32 = (): number => { need(4); const v = dv.getUint32(o, le); o += 4; return v; };
    let code = u32(), dims = 2;
    if (code & 0x20000000) u32();
    if (code & 0x80000000) dims++;
    if (code & 0x40000000) dims++;
    code &= 0x0fffffff;
    const k = Math.floor(code / 1000);
    if (k > 3) throw new FormatError('bad WKB type');
    dims += k === 3 ? 2 : k > 0 ? 1 : 0;
    const type = CODES[(code % 1000) - 1];
    if (!type) throw new FormatError('bad WKB type');
    const pos = (): Position => {
      need(8 * dims);
      const p: Position = [];
      for (let i = 0; i < dims; i++) { p.push(dv.getFloat64(o, le)); o += 8; }
      return p;
    };
    const many = <T>(min: number, f: () => T): T[] => {
      const n = u32();
      if (n * min > b.length - o) throw new FormatError('WKB count exceeds the data');
      return Array.from({ length: n }, f);
    };
    const seq = (): Position[] => many(16, pos);
    const sub = (t: string): never[] => many(9, () => {
      const g = geom(nest + 1);
      if (g.type !== t || g.type === 'GeometryCollection') throw new FormatError('wrong member type');
      return g.coordinates as never;
    });
    switch (type) {
      case 'Point': return { type, coordinates: pos() };
      case 'LineString': return { type, coordinates: seq() };
      case 'Polygon': return { type, coordinates: many(4, seq) };
      case 'MultiPoint': return { type, coordinates: sub('Point') };
      case 'MultiLineString': return { type, coordinates: sub('LineString') };
      case 'MultiPolygon': return { type, coordinates: sub('Polygon') };
      case 'GeometryCollection': return { type, geometries: many(9, () => geom(nest + 1)) };
    }
  };
  const g = geom(0);
  if (o !== b.length) throw new FormatError('trailing bytes after WKB');
  return g;
}
