import { ringArea, type Pt } from '../geom/types.js';
import { FormatError } from './geojson.js';
import { PbReader, PbWriter, unzigzag, zigzag } from './protobuf.js';

export type Value = string | number | boolean;
export type Kind = 'point' | 'line' | 'polygon';

/** Geometry in tile units. Points use one path per point; polygon rings are open, shell then holes. */
export interface TileFeature { id?: number; kind: Kind; paths: Pt[][]; properties: Record<string, Value> }
export interface TileLayer { name: string; extent: number; features: TileFeature[] }

const KINDS: readonly (Kind | null)[] = [null, 'point', 'line', 'polygon'];

function commands(f: TileFeature): number[] {
  const out: number[] = [];
  let x = 0, y = 0;
  const move = (p: Pt): void => {
    out.push(zigzag(p[0] - x), zigzag(p[1] - y));
    x = p[0]; y = p[1];
  };
  if (f.kind === 'point') {
    if (f.paths.length) out.push(1 | (f.paths.length << 3));
    for (const p of f.paths) move(p[0]!);
    return out;
  }
  for (const p of f.paths) {
    if (p.length < (f.kind === 'line' ? 2 : 3)) continue;
    out.push(9);
    move(p[0]!);
    out.push(2 | ((p.length - 1) << 3));
    for (let i = 1; i < p.length; i++) move(p[i]!);
    if (f.kind === 'polygon') out.push(15);
  }
  return out;
}

/** Encode a Mapbox Vector Tile, version 2. */
export function encodeTile(layers: readonly TileLayer[]): Uint8Array {
  const w = new PbWriter();
  for (const l of layers) {
    w.message(3, m => {
      m.uint(15, 2).string(1, l.name);
      const keys = new Map<string, number>(), vals = new Map<string, { i: number; v: Value }>();
      for (const f of l.features) {
        const tags: number[] = [];
        for (const [k, v] of Object.entries(f.properties)) {
          let ki = keys.get(k);
          if (ki === undefined) { ki = keys.size; keys.set(k, ki); }
          const vk = `${typeof v}:${Object.is(v, -0) ? '-0' : String(v)}`;
          let e = vals.get(vk);
          if (!e) { e = { i: vals.size, v }; vals.set(vk, e); }
          tags.push(ki, e.i);
        }
        const cmd = commands(f);
        if (!cmd.length) continue;
        m.message(2, q => {
          if (f.id !== undefined) q.uint(1, f.id);
          if (tags.length) q.packed(2, tags);
          q.uint(3, KINDS.indexOf(f.kind));
          q.packed(4, cmd);
        });
      }
      for (const k of keys.keys()) m.string(3, k);
      for (const { v } of vals.values()) {
        m.message(4, q => {
          if (typeof v === 'string') q.string(1, v);
          else if (typeof v === 'boolean') q.uint(7, v ? 1 : 0);
          else if (Number.isSafeInteger(v) && v >= 0 && !Object.is(v, -0)) q.uint(5, v);
          else if (Number.isSafeInteger(v) && v < 0) q.uint(6, zigzagSafe(v));
          else q.double(3, v);
        });
      }
      m.uint(5, l.extent);
    });
  }
  return w.finish();
}

function zigzagSafe(v: number): number {
  const z = zigzag(v);
  if (!Number.isSafeInteger(z)) throw new RangeError('integer too large to encode');
  return z;
}

export function decodeTile(b: Uint8Array): TileLayer[] {
  const out: TileLayer[] = [];
  const r = new PbReader(b);
  r.fields((f, w) => {
    if (f !== 3 || w !== 2) return false;
    out.push(layer(r.bytes()));
    return true;
  });
  return out;
}

function layer(b: Uint8Array): TileLayer {
  const r = new PbReader(b), keys: string[] = [], vals: Value[] = [], raw: Uint8Array[] = [];
  let name = '', extent = 4096, version = 1;
  r.fields((f, w) => {
    if (f === 15 && w === 0) version = r.varint();
    else if (f === 1 && w === 2) name = r.string();
    else if (f === 2 && w === 2) raw.push(r.bytes());
    else if (f === 3 && w === 2) keys.push(r.string());
    else if (f === 4 && w === 2) vals.push(value(r.bytes()));
    else if (f === 5 && w === 0) extent = r.varint();
    else return false;
    return true;
  });
  if (version !== 1 && version !== 2) throw new FormatError(`unsupported tile version ${version}`);
  if (extent === 0) throw new FormatError('layer extent is zero');
  return { name, extent, features: raw.map(x => feature(x, keys, vals)) };
}

function value(b: Uint8Array): Value {
  const r = new PbReader(b);
  let v: Value = '';
  r.fields((f, w) => {
    if (f === 1 && w === 2) v = r.string();
    else if (f === 2 && w === 5) v = r.float();
    else if (f === 3 && w === 1) v = r.double();
    else if (f === 4 && w === 0) v = r.int64();
    else if (f === 5 && w === 0) v = r.varint();
    else if (f === 6 && w === 0) v = unzigzag(r.varint());
    else if (f === 7 && w === 0) v = r.varint() !== 0;
    else return false;
    return true;
  });
  return v;
}

function feature(b: Uint8Array, keys: string[], vals: Value[]): TileFeature {
  const r = new PbReader(b);
  let id: number | undefined, kind: Kind | null = null, tags: number[] = [], cmd: number[] = [];
  r.fields((f, w) => {
    if (f === 1 && w === 0) id = r.varint();
    else if (f === 2 && w === 2) tags = r.packed();
    else if (f === 3 && w === 0) kind = KINDS[r.varint()] ?? null;
    else if (f === 4 && w === 2) cmd = r.packed();
    else return false;
    return true;
  });
  if (!kind) throw new FormatError('unknown geometry type');
  if (tags.length % 2) throw new FormatError('odd tag count');
  const properties: Record<string, Value> = {};
  for (let i = 0; i < tags.length; i += 2) {
    const k = keys[tags[i]!], v = vals[tags[i + 1]!];
    if (k === undefined || v === undefined) throw new FormatError('tag out of range');
    Object.defineProperty(properties, k, { value: v, enumerable: true, writable: true, configurable: true });
  }
  const paths: Pt[][] = [];
  let x = 0, y = 0;
  for (let i = 0; i < cmd.length;) {
    const c = cmd[i]! & 7, n = Math.floor(cmd[i]! / 8);
    i++;
    if (c === 7) continue;
    if (c !== 1 && c !== 2) throw new FormatError(`unknown command ${c}`);
    if (2 * n > cmd.length - i) throw new FormatError('geometry ends early');
    if (c === 2 && !paths.length) throw new FormatError('line before move');
    for (let k = 0; k < n; k++, i += 2) {
      x += unzigzag(cmd[i]!); y += unzigzag(cmd[i + 1]!);
      if (c === 1) paths.push([[x, y]]); else paths[paths.length - 1]!.push([x, y]);
    }
  }
  const out: TileFeature = { kind, paths, properties };
  if (id !== undefined) out.id = id;
  return out;
}

/** Group rings into polygons. Tile y points down, so a shell has positive area in tile coordinates. */
export function groupRings(paths: readonly Pt[][]): Pt[][][] {
  const out: Pt[][][] = [];
  for (const p of paths) {
    if (ringArea(p) > 0 || !out.length) out.push([p]); else out[out.length - 1]!.push(p);
  }
  return out;
}
