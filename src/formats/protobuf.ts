import { FormatError } from './geojson.js';

/** Growable protobuf writer: varints, zigzag, doubles, strings and nested messages. */
export class PbWriter {
  private buf = new Uint8Array(256);
  private n = 0;

  private room(k: number): void {
    if (this.n + k <= this.buf.length) return;
    const b = new Uint8Array(Math.max(this.buf.length * 2, this.n + k));
    b.set(this.buf);
    this.buf = b;
  }

  /** Unsigned varint of an integer in [0, 2^53). */
  varint(v: number): this {
    if (!Number.isSafeInteger(v) || v < 0) throw new RangeError('varint out of range');
    this.room(10);
    while (v >= 128) {
      this.buf[this.n++] = (v % 128) | 128;
      v = Math.floor(v / 128);
    }
    this.buf[this.n++] = v;
    return this;
  }

  tag(field: number, wire: number): this { return this.varint(field * 8 + wire); }
  uint(field: number, v: number): this { return this.tag(field, 0).varint(v); }
  bytes(field: number, b: Uint8Array): this {
    this.tag(field, 2).varint(b.length);
    this.room(b.length);
    this.buf.set(b, this.n);
    this.n += b.length;
    return this;
  }

  string(field: number, s: string): this { return this.bytes(field, new TextEncoder().encode(s)); }
  message(field: number, f: (w: PbWriter) => void): this {
    const w = new PbWriter();
    f(w);
    return this.bytes(field, w.finish());
  }

  packed(field: number, vs: readonly number[]): this {
    const w = new PbWriter();
    for (const v of vs) w.varint(v);
    return this.bytes(field, w.finish());
  }

  double(field: number, v: number): this {
    this.tag(field, 1);
    this.room(8);
    new DataView(this.buf.buffer).setFloat64(this.n, v, true);
    this.n += 8;
    return this;
  }

  finish(): Uint8Array { return this.buf.slice(0, this.n); }
}

/** Bounds-checked protobuf reader. */
export class PbReader {
  private pos = 0;
  private readonly dv: DataView;
  constructor(private readonly b: Uint8Array) { this.dv = new DataView(b.buffer, b.byteOffset, b.byteLength); }

  get done(): boolean { return this.pos >= this.b.length; }

  varint(): number {
    let v = 0, m = 1;
    for (let i = 0; i < 10; i++) {
      if (this.pos >= this.b.length) throw new FormatError('varint ends early');
      const c = this.b[this.pos++]!;
      v += (c & 127) * m;
      if (c < 128) {
        if (v > Number.MAX_SAFE_INTEGER) throw new FormatError('varint too large');
        return v;
      }
      m *= 128;
    }
    throw new FormatError('varint too long');
  }

  /** A signed int64 varint (two's complement), as used for `int_value`. */
  int64(): number {
    let v = 0n, s = 0n;
    for (let i = 0; i < 10; i++) {
      if (this.pos >= this.b.length) throw new FormatError('varint ends early');
      const c = this.b[this.pos++]!;
      v |= BigInt(c & 127) << s;
      if (c < 128) return Number(BigInt.asIntN(64, v));
      s += 7n;
    }
    throw new FormatError('varint too long');
  }

  bytes(): Uint8Array {
    const n = this.varint();
    if (n > this.b.length - this.pos) throw new FormatError('field runs past the end');
    const r = this.b.subarray(this.pos, this.pos + n);
    this.pos += n;
    return r;
  }

  string(): string { return new TextDecoder().decode(this.bytes()); }
  private fixed(n: number): number {
    if (this.b.length - this.pos < n) throw new FormatError('number ends early');
    this.pos += n;
    return this.pos - n;
  }

  double(): number { return this.dv.getFloat64(this.fixed(8), true); }
  float(): number { return this.dv.getFloat32(this.fixed(4), true); }

  packed(): number[] {
    const r = new PbReader(this.bytes()), out: number[] = [];
    while (!r.done) out.push(r.varint());
    return out;
  }

  skip(wire: number): void {
    if (wire === 0) this.int64();
    else if (wire === 1) this.fixed(8);
    else if (wire === 2) this.bytes();
    else if (wire === 5) this.fixed(4);
    else throw new FormatError(`unsupported wire type ${wire}`);
  }

  /** Visit every field; the callback returns false for a field it does not know. */
  fields(f: (field: number, wire: number) => boolean): void {
    while (!this.done) {
      const t = this.varint(), field = Math.floor(t / 8), wire = t % 8;
      if (field === 0) throw new FormatError('field number 0');
      if (!f(field, wire)) this.skip(wire);
    }
  }
}

export const zigzag = (v: number): number => (v >= 0 ? 2 * v : -2 * v - 1);
export const unzigzag = (v: number): number => (v % 2 ? -(v + 1) / 2 : v / 2);
