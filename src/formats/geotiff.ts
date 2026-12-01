import { FormatError } from './geojson.js';

/** A single-band raster with a north-up geographic or projected frame. */
export interface GeoRaster {
  width: number; height: number; data: Float32Array;
  /** Map coordinates of the top-left corner and the cell size. */
  originX: number; originY: number; cellX: number; cellY: number;
  noData?: number;
  /** EPSG-style code; kept as given. */
  epsg: number; geographic: boolean;
}

/** Baseline strips: float32, or int16 when asked, uncompressed or PackBits. */
export function writeGeoTiff(r: GeoRaster, opt: { int16?: boolean; packbits?: boolean } = {}): Uint8Array {
  if (r.data.length !== r.width * r.height || r.width < 1 || r.height < 1) throw new RangeError('raster size mismatch');
  const bps = opt.int16 ? 2 : 4, rows = Math.max(1, Math.min(r.height, Math.floor(8192 / (bps * r.width)) || 1));
  const strips: Uint8Array[] = [];
  for (let y = 0; y < r.height; y += rows) {
    const h = Math.min(rows, r.height - y), raw = new Uint8Array(h * r.width * bps), d = new DataView(raw.buffer);
    for (let i = 0; i < h * r.width; i++) {
      const v = r.data[y * r.width + i]!;
      if (opt.int16) d.setInt16(2 * i, Math.max(-32768, Math.min(32767, Math.round(v))), true); else d.setFloat32(4 * i, v, true);
    }
    // PackBits never runs across a row boundary.
    strips.push(opt.packbits ? concat(Array.from({ length: h }, (_, k) => pack(raw.subarray(k * r.width * bps, (k + 1) * r.width * bps)))) : raw);
  }
  type Tag = [tag: number, type: 2 | 3 | 4 | 12, values: number[] | string];
  const geo = [1, 1, 0, 3, 1024, 0, 1, r.geographic ? 2 : 1, 1025, 0, 1, 1, r.geographic ? 2048 : 3072, 0, 1, r.epsg];
  const tags: Tag[] = [
    [256, 4, [r.width]], [257, 4, [r.height]], [258, 3, [bps * 8]], [259, 3, [opt.packbits ? 32773 : 1]], [262, 3, [1]],
    [273, 4, strips.map(() => 0)], [277, 3, [1]], [278, 4, [rows]], [279, 4, strips.map(s => s.length)], [339, 3, [opt.int16 ? 2 : 3]],
    [33550, 12, [r.cellX, r.cellY, 0]], [33922, 12, [0, 0, 0, r.originX, r.originY, 0]], [34735, 3, geo],
  ];
  if (r.noData !== undefined) tags.push([42113, 2, `${r.noData}\0`]);
  const size = { 2: 1, 3: 2, 4: 4, 12: 8 };
  const ifd = 8, ifdLen = 2 + 12 * tags.length + 4;
  let extra = ifd + ifdLen;
  const place = tags.map(([, t, v]) => {
    const n = v.length * size[t];
    if (n <= 4) return -1;
    if (extra % 2) extra++;
    const at = extra;
    extra += n;
    return at;
  });
  if (extra % 2) extra++;
  const out = new Uint8Array(extra + strips.reduce((s, x) => s + x.length + (x.length & 1), 0)), d = new DataView(out.buffer);
  out.set([73, 73]); d.setUint16(2, 42, true); d.setUint32(4, ifd, true); d.setUint16(ifd, tags.length, true);
  let at = extra;
  const offs = strips.map(s => { const o = at; out.set(s, o); at += s.length + (s.length & 1); return o; });
  tags[5]![2] = offs;
  tags.forEach(([tag, t, v], i) => {
    const o = ifd + 2 + 12 * i;
    d.setUint16(o, tag, true); d.setUint16(o + 2, t, true); d.setUint32(o + 4, v.length, true);
    let w = o + 8;
    if (place[i]! >= 0) { d.setUint32(w, place[i]!, true); w = place[i]!; }
    for (let k = 0; k < v.length; k++) {
      if (typeof v === 'string') d.setUint8(w + k, v.charCodeAt(k));
      else if (t === 3) d.setUint16(w + 2 * k, v[k]!, true);
      else if (t === 4) d.setUint32(w + 4 * k, v[k]!, true);
      else d.setFloat64(w + 8 * k, v[k]!, true);
    }
  });
  return out;
}

function concat(a: Uint8Array[]): Uint8Array {
  const o = new Uint8Array(a.reduce((s, x) => s + x.length, 0));
  let n = 0;
  for (const x of a) { o.set(x, n); n += x.length; }
  return o;
}

function pack(b: Uint8Array): Uint8Array {
  const o: number[] = [];
  for (let i = 0; i < b.length;) {
    let r = 1;
    while (r < 128 && i + r < b.length && b[i + r] === b[i]) r++;
    if (r >= 3) { o.push(257 - r, b[i]!); i += r; continue; }
    let n = 0;
    while (n < 128 && i + n < b.length && !(b[i + n] === b[i + n + 1] && b[i + n] === b[i + n + 2] && i + n + 2 < b.length)) n++;
    o.push(n - 1, ...b.subarray(i, i + n));
    i += n;
  }
  return Uint8Array.from(o);
}

function unpack(b: Uint8Array, size: number): Uint8Array {
  const o = new Uint8Array(size);
  let n = 0;
  for (let i = 0; i < b.length && n < size;) {
    const c = b[i++]!;
    if (c < 128) {
      if (i + c + 1 > b.length || n + c + 1 > size) throw new FormatError('PackBits data overruns');
      o.set(b.subarray(i, i + c + 1), n); i += c + 1; n += c + 1;
    } else if (c > 128) {
      if (i >= b.length || n + 257 - c > size) throw new FormatError('PackBits data overruns');
      o.fill(b[i++]!, n, n + 257 - c); n += 257 - c;
    }
  }
  if (n !== size) throw new FormatError('strip is too short');
  return o;
}

/** Reads single-band strip TIFFs in either byte order: 8/16/32-bit integers or 32/64-bit floats, raw or PackBits. */
export function readGeoTiff(b: Uint8Array): GeoRaster {
  const d = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (b.length < 8 || (b[0] !== 73 && b[0] !== 77) || b[0] !== b[1]) throw new FormatError('not a TIFF');
  const le = b[0] === 73;
  if (d.getUint16(2, le) !== 42) throw new FormatError('not a classic TIFF');
  const ifd = d.getUint32(4, le);
  if (ifd + 2 > b.length) throw new FormatError('directory past the end');
  const n = d.getUint16(ifd, le), tags = new Map<number, number[]>();
  if (ifd + 2 + 12 * n > b.length) throw new FormatError('directory past the end');
  const size: Record<number, number> = { 1: 1, 2: 1, 3: 2, 4: 4, 11: 4, 12: 8 };
  for (let i = 0; i < n; i++) {
    const o = ifd + 2 + 12 * i, t = d.getUint16(o + 2, le), c = d.getUint32(o + 4, le), s = size[t];
    if (!s) continue;
    const at = c * s <= 4 ? o + 8 : d.getUint32(o + 8, le);
    if (at + c * s > b.length) throw new FormatError('tag past the end');
    tags.set(d.getUint16(o, le), Array.from({ length: c }, (_, k) => {
      const p = at + k * s;
      return s === 1 ? d.getUint8(p) : t === 3 ? d.getUint16(p, le) : t === 4 ? d.getUint32(p, le) : t === 11 ? d.getFloat32(p, le) : d.getFloat64(p, le);
    }));
  }
  const one = (t: number, def?: number): number => {
    const v = tags.get(t)?.[0] ?? def;
    if (v === undefined) throw new FormatError(`missing tag ${t}`);
    return v;
  };
  const width = one(256), height = one(257), bits = one(258, 1), comp = one(259, 1), fmt = one(339, 1), rows = Math.min(one(278, height), height);
  if (one(277, 1) !== 1) throw new FormatError('only single-band rasters are supported');
  if (comp !== 1 && comp !== 32773) throw new FormatError(`unsupported compression ${comp}`);
  if (!width || !height || !rows || width * height > 2 ** 27) throw new FormatError('bad raster size');
  const bps = bits / 8;
  const get: ((v: DataView, o: number) => number) | null =
    fmt === 3 ? (bits === 32 ? (v, o) => v.getFloat32(o, le) : bits === 64 ? (v, o) => v.getFloat64(o, le) : null)
      : bits === 8 ? (v, o) => (fmt === 2 ? v.getInt8(o) : v.getUint8(o))
        : bits === 16 ? (v, o) => (fmt === 2 ? v.getInt16(o, le) : v.getUint16(o, le))
          : bits === 32 ? (v, o) => (fmt === 2 ? v.getInt32(o, le) : v.getUint32(o, le)) : null;
  if (!get) throw new FormatError('unsupported sample format');
  const offs = tags.get(273) ?? [], lens = tags.get(279) ?? [];
  if (offs.length !== Math.ceil(height / rows) || lens.length !== offs.length) throw new FormatError('strip count mismatch');
  // Reject impossible sizes before allocating: PackBits cannot expand by more than 64.
  const avail = lens.reduce((s, x) => s + x, 0) * (comp === 1 ? 1 : 64);
  if (width * height * bps > avail) throw new FormatError('strips are too short');
  const data = new Float32Array(width * height);
  offs.forEach((o, i) => {
    const h = Math.min(rows, height - i * rows), want = h * width * bps, len = lens[i]!;
    if (o + len > b.length) throw new FormatError('strip past the end');
    const raw = comp === 1 ? b.subarray(o, o + len) : unpack(b.subarray(o, o + len), want);
    if (raw.length < want) throw new FormatError('strip is too short');
    const v = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
    for (let k = 0; k < h * width; k++) data[i * rows * width + k] = get(v, k * bps);
  });
  const scale = tags.get(33550) ?? [1, 1, 0], tie = tags.get(33922) ?? [0, 0, 0, 0, 0, 0], geo = tags.get(34735) ?? [];
  let epsg = 0, geographic = true;
  for (let i = 4; i + 3 < geo.length; i += 4) {
    if (geo[i] === 1024) geographic = geo[i + 3] === 2;
    if (geo[i] === 2048 || geo[i] === 3072) epsg = geo[i + 3]!;
  }
  const out: GeoRaster = {
    width, height, data, epsg, geographic, cellX: scale[0]!, cellY: scale[1]!,
    originX: tie[3]! - tie[0]! * scale[0]!, originY: tie[4]! + tie[1]! * scale[1]!,
  };
  const nd = tags.get(42113);
  if (nd) out.noData = Number(String.fromCharCode(...nd.slice(0, 64)).replace(/\0.*$/s, ''));
  return out;
}
