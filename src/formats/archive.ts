import { FormatError } from './geojson.js';
import { PbReader, PbWriter } from './protobuf.js';

/**
 * GTA, a single-file tile archive. Tiles are numbered along a Hilbert curve zoom by zoom; identical tiles
 * are stored once; runs of equal neighbours share a directory entry; a reader needs only the header and
 * directory to find any tile's byte range.
 *
 * Layout: magic "GTA1", u32 directory length, u32 metadata length, u32 reserved, directory, metadata, data.
 */
export function tileId(z: number, x: number, y: number): number {
  const n = 2 ** z;
  if (!(Number.isInteger(z) && z >= 0 && z <= 24 && x >= 0 && y >= 0 && x < n && y < n)) throw new RangeError('no such tile');
  let d = 0;
  for (let s = n / 2; s >= 1; s /= 2) {
    const rx = Math.floor(x / s) & 1, ry = Math.floor(y / s) & 1;
    d += s * s * ((3 * rx) ^ ry);
    x %= s; y %= s;
    if (ry === 0) {
      if (rx === 1) { x = s - 1 - x; y = s - 1 - y; }
      const t = x; x = y; y = t;
    }
  }
  return (4 ** z - 1) / 3 + d;
}

interface Entry { id: number; run: number; offset: number; length: number }

export interface ArchiveInput { z: number; x: number; y: number; data: Uint8Array }

function hash(b: Uint8Array): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < b.length; i++) h = Math.imul(h ^ b[i]!, 0x01000193);
  return h >>> 0;
}

const same = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((v, i) => v === b[i]);

export function writeArchive(tiles: readonly ArchiveInput[], metadata: Record<string, unknown>): Uint8Array {
  const sorted = tiles.map(t => ({ id: tileId(t.z, t.x, t.y), data: t.data })).sort((a, b) => a.id - b.id);
  const chunks: Uint8Array[] = [], seen = new Map<number, { offset: number; data: Uint8Array }[]>(), entries: Entry[] = [];
  let at = 0;
  for (const t of sorted) {
    const prev = entries[entries.length - 1];
    if (prev && prev.id + prev.run - 1 >= t.id) throw new RangeError('duplicate tile');
    const h = hash(t.data), bucket = seen.get(h) ?? [];
    let hit = bucket.find(b => same(b.data, t.data));
    if (!hit) {
      hit = { offset: at, data: t.data };
      bucket.push(hit); seen.set(h, bucket);
      chunks.push(t.data);
      at += t.data.length;
    }
    if (prev && prev.offset === hit.offset && prev.length === t.data.length && prev.id + prev.run === t.id) prev.run++;
    else entries.push({ id: t.id, run: 1, offset: hit.offset, length: t.data.length });
  }
  // Columns compress well as varints: id deltas, runs, lengths, then offsets (0 = follows the previous entry).
  const w = new PbWriter();
  w.varint(entries.length);
  entries.forEach((e, i) => w.varint(e.id - (i ? entries[i - 1]!.id : 0)));
  entries.forEach(e => w.varint(e.run));
  entries.forEach(e => w.varint(e.length));
  entries.forEach((e, i) => {
    const p = entries[i - 1];
    w.varint(p && e.offset === p.offset + p.length ? 0 : e.offset + 1);
  });
  const dir = w.finish(), meta = new TextEncoder().encode(JSON.stringify(metadata));
  const out = new Uint8Array(16 + dir.length + meta.length + at), d = new DataView(out.buffer);
  out.set([71, 84, 65, 49]);
  d.setUint32(4, dir.length, true); d.setUint32(8, meta.length, true);
  out.set(dir, 16); out.set(meta, 16 + dir.length);
  let o = 16 + dir.length + meta.length;
  for (const c of chunks) { out.set(c, o); o += c.length; }
  return out;
}

export class Archive {
  readonly metadata: Record<string, unknown>;
  private readonly entries: Entry[] = [];
  private readonly base: number;

  constructor(private readonly b: Uint8Array) {
    if (b.length < 16 || b[0] !== 71 || b[1] !== 84 || b[2] !== 65 || b[3] !== 49) throw new FormatError('not a GTA archive');
    const d = new DataView(b.buffer, b.byteOffset, b.byteLength), dl = d.getUint32(4, true), ml = d.getUint32(8, true);
    this.base = 16 + dl + ml;
    if (this.base > b.length) throw new FormatError('archive header runs past the end');
    const r = new PbReader(b.subarray(16, 16 + dl)), n = r.varint();
    if (n > dl) throw new FormatError('archive directory is too short');
    const col = (): number[] => Array.from({ length: n }, () => r.varint());
    const ids = col(), runs = col(), lens = col(), offs = col();
    let id = 0, end = 0;
    for (let i = 0; i < n; i++) {
      id += ids[i]!;
      const offset = offs[i] === 0 ? end : offs[i]! - 1;
      end = offset + lens[i]!;
      if (this.base + end > b.length) throw new FormatError('tile runs past the end');
      this.entries.push({ id, run: runs[i]!, offset, length: lens[i]! });
    }
    try {
      this.metadata = JSON.parse(new TextDecoder().decode(b.subarray(16 + dl, this.base))) as Record<string, unknown>;
    } catch { throw new FormatError('archive metadata is not JSON'); }
  }

  get tileCount(): number { return this.entries.reduce((s, e) => s + e.run, 0); }
  get entryCount(): number { return this.entries.length; }

  tile(z: number, x: number, y: number): Uint8Array | null {
    const id = tileId(z, x, y);
    let lo = 0, hi = this.entries.length - 1;
    while (lo <= hi) {
      const m = (lo + hi) >> 1, e = this.entries[m]!;
      if (id < e.id) hi = m - 1;
      else if (id >= e.id + e.run) lo = m + 1;
      else return this.b.subarray(this.base + e.offset, this.base + e.offset + e.length);
    }
    return null;
  }
}
