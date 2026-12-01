import { hilbert16 } from '../geom/cdt.js';
import type { Rect } from '../geom/rtree.js';
import { FormatError, positions, type Feature, type FeatureCollection } from './geojson.js';
import { parseWkb, writeWkb } from './wk.js';

/**
 * GIX, an indexed feature file: features sorted along a Hilbert curve behind a packed R-tree, so a box
 * query reads only the index nodes and features it needs.
 *
 * Layout: magic "GIX1", u32 count, u32 index nodes, u32 data start; index nodes (4 float64 + u32 first + u32
 * count/leaf flag); feature offsets (u32 x count+1); features (u32 property length, JSON, WKB).
 */
const FAN = 16, NODE = 40;

interface Built { box: Rect; first: number; count: number; leaf: boolean }

function bounds(f: Feature): Rect {
  const b = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
  for (const p of positions(f.geometry)) {
    b.x0 = Math.min(b.x0, p[0]!); b.x1 = Math.max(b.x1, p[0]!); b.y0 = Math.min(b.y0, p[1]!); b.y1 = Math.max(b.y1, p[1]!);
  }
  return b;
}

const join = (bs: readonly Rect[]): Rect => ({
  x0: Math.min(...bs.map(b => b.x0)), y0: Math.min(...bs.map(b => b.y0)),
  x1: Math.max(...bs.map(b => b.x1)), y1: Math.max(...bs.map(b => b.y1)),
});

export function writeGix(fc: FeatureCollection): Uint8Array {
  const all = fc.features.map(f => ({ f, b: bounds(f) }));
  const real = all.filter(a => a.b.x0 <= a.b.x1).map(a => a.b);
  const box = real.length ? real.reduce((m, b) => join([m, b])) : { x0: 0, y0: 0, x1: 1, y1: 1 };
  const w = box.x1 - box.x0 || 1, h = box.y1 - box.y0 || 1;
  const pos = (b: Rect): number => b.x0 > b.x1 ? -1 : hilbert16(Math.floor((((b.x0 + b.x1) / 2 - box.x0) / w) * 65535), Math.floor((((b.y0 + b.y1) / 2 - box.y0) / h) * 65535));
  all.sort((p, q) => pos(p.b) - pos(q.b));
  const enc = new TextEncoder();
  const bodies = all.map(({ f }) => {
    const p = enc.encode(JSON.stringify({ i: f.id, p: f.properties })), g = f.geometry ? writeWkb(f.geometry) : new Uint8Array(0);
    const o = new Uint8Array(4 + p.length + g.length);
    new DataView(o.buffer).setUint32(0, p.length, true);
    o.set(p, 4); o.set(g, 4 + p.length);
    return o;
  });
  // Levels bottom-up; stored root first.
  const levels: Built[][] = [];
  let cur: Built[] = [];
  for (let i = 0; i < all.length; i += FAN) {
    const s = all.slice(i, i + FAN);
    cur.push({ box: join(s.map(x => x.b)), first: i, count: s.length, leaf: true });
  }
  while (cur.length) {
    levels.unshift(cur);
    if (cur.length === 1) break;
    const up: Built[] = [];
    for (let i = 0; i < cur.length; i += FAN) {
      const s = cur.slice(i, i + FAN);
      up.push({ box: join(s.map(x => x.box)), first: i, count: s.length, leaf: false });
    }
    cur = up;
  }
  const starts: number[] = [];
  let nodes = 0;
  for (const l of levels) { starts.push(nodes); nodes += l.length; }
  const dataStart = 16 + nodes * NODE + 4 * (all.length + 1);
  const out = new Uint8Array(dataStart + bodies.reduce((s, b) => s + b.length, 0)), d = new DataView(out.buffer);
  out.set([71, 73, 88, 49]);
  d.setUint32(4, all.length, true); d.setUint32(8, nodes, true); d.setUint32(12, dataStart, true);
  let o = 16;
  levels.forEach((l, k) => l.forEach(n => {
    [n.box.x0, n.box.y0, n.box.x1, n.box.y1].forEach((v, i) => d.setFloat64(o + 8 * i, v, true));
    d.setUint32(o + 32, n.leaf ? n.first : starts[k + 1]! + n.first, true);
    d.setUint32(o + 36, n.count * 2 + (n.leaf ? 1 : 0), true);
    o += NODE;
  }));
  let at = 0;
  bodies.forEach((b, i) => { d.setUint32(o + 4 * i, at, true); out.set(b, dataStart + at); at += b.length; });
  d.setUint32(o + 4 * all.length, at, true);
  return out;
}

export class Gix {
  readonly count: number;
  private readonly d: DataView;
  private readonly nodes: number;
  private readonly data: number;
  /** Index nodes and features touched by the last query. */
  touched = { nodes: 0, features: 0 };

  constructor(private readonly b: Uint8Array) {
    if (b.length < 16 || b[0] !== 71 || b[1] !== 73 || b[2] !== 88 || b[3] !== 49) throw new FormatError('not a GIX file');
    this.d = new DataView(b.buffer, b.byteOffset, b.byteLength);
    this.count = this.d.getUint32(4, true); this.nodes = this.d.getUint32(8, true); this.data = this.d.getUint32(12, true);
    if (this.data !== 16 + this.nodes * NODE + 4 * (this.count + 1) || this.data > b.length) throw new FormatError('GIX header does not match its size');
  }

  feature(i: number): Feature {
    const t = 16 + this.nodes * NODE;
    const s = this.data + this.d.getUint32(t + 4 * i, true), e = this.data + this.d.getUint32(t + 4 * i + 4, true);
    if (e > this.b.length || e - s < 4) throw new FormatError('feature runs past the end');
    const pl = this.d.getUint32(s, true);
    if (pl > e - s - 4) throw new FormatError('feature properties run past the end');
    let o: { i?: string | number; p?: Record<string, unknown> | null };
    try { o = JSON.parse(new TextDecoder().decode(this.b.subarray(s + 4, s + 4 + pl))) as typeof o; } catch { throw new FormatError('feature properties are not JSON'); }
    if (typeof o !== 'object' || o === null) throw new FormatError('feature properties are not an object');
    const f: Feature = { type: 'Feature', geometry: s + 4 + pl === e ? null : parseWkb(this.b.subarray(s + 4 + pl, e)), properties: o.p ?? null };
    if (o.i !== undefined) f.id = o.i;
    return f;
  }

  search(q: Rect): Feature[] {
    this.touched = { nodes: 0, features: 0 };
    const out: Feature[] = [], st = this.nodes ? [0] : [];
    let budget = this.nodes;
    while (st.length) {
      const n = st.pop()!, o = 16 + n * NODE;
      if (n >= this.nodes || budget-- <= 0) throw new FormatError('corrupt index');
      this.touched.nodes++;
      const [x0, y0, x1, y1] = [0, 8, 16, 24].map(k => this.d.getFloat64(o + k, true)) as [number, number, number, number];
      if (!(x0 <= q.x1 && x1 >= q.x0 && y0 <= q.y1 && y1 >= q.y0)) continue;
      const first = this.d.getUint32(o + 32, true), c = this.d.getUint32(o + 36, true), leaf = c % 2 === 1, k = c >> 1;
      if (leaf ? first + k > this.count : first + k > this.nodes) throw new FormatError('corrupt index');
      for (let i = 0; i < k; i++) {
        if (!leaf) { st.push(first + i); continue; }
        this.touched.features++;
        const f = this.feature(first + i), b = bounds(f);
        if (b.x0 <= q.x1 && b.x1 >= q.x0 && b.y0 <= q.y1 && b.y1 >= q.y0) out.push(f);
      }
    }
    return out;
  }

  all(): FeatureCollection {
    return { type: 'FeatureCollection', features: Array.from({ length: this.count }, (_, i) => this.feature(i)) };
  }
}
