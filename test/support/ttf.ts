/** Just enough TrueType to outline Latin text for off-screen pictures: cmap 4, glyf (simple and composite), hmtx. */
export interface Outline { advance: number; contours: [number, number][][] }

export class Font {
  readonly unitsPerEm: number;
  private readonly d: DataView;
  private readonly t = new Map<string, number>();
  private readonly longLoca: boolean;
  private readonly metrics: number;
  private readonly cmap: number;
  private readonly cache = new Map<number, Outline>();

  constructor(b: Uint8Array) {
    this.d = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const n = this.d.getUint16(4);
    for (let i = 0; i < n; i++) {
      const o = 12 + 16 * i;
      this.t.set(String.fromCharCode(...b.subarray(o, o + 4)), this.d.getUint32(o + 8));
    }
    const head = this.t.get('head')!;
    this.unitsPerEm = this.d.getUint16(head + 18);
    this.longLoca = this.d.getInt16(head + 50) === 1;
    this.metrics = this.d.getUint16(this.t.get('hhea')! + 34);
    const cm = this.t.get('cmap')!, k = this.d.getUint16(cm + 2);
    let at = 0;
    for (let i = 0; i < k; i++) {
      const o = cm + this.d.getUint32(cm + 8 + 8 * i);
      if (this.d.getUint16(o) === 4) at = o;
    }
    this.cmap = at;
  }

  glyph(code: number): number {
    const d = this.d, o = this.cmap, s = d.getUint16(o + 6) / 2;
    for (let i = 0; i < s; i++) {
      if (d.getUint16(o + 14 + 2 * i) < code) continue;
      const start = d.getUint16(o + 16 + 2 * s + 2 * i);
      if (start > code) return 0;
      const delta = d.getInt16(o + 16 + 4 * s + 2 * i), ro = o + 16 + 6 * s + 2 * i, range = d.getUint16(ro);
      if (!range) return (code + delta) & 0xffff;
      const g = d.getUint16(ro + range + 2 * (code - start));
      return g ? (g + delta) & 0xffff : 0;
    }
    return 0;
  }

  outline(g: number): Outline {
    let r = this.cache.get(g);
    if (!r) {
      const h = this.t.get('hmtx')!, advance = this.d.getUint16(h + 4 * Math.min(g, this.metrics - 1));
      r = { advance, contours: this.read(g, 0) };
      this.cache.set(g, r);
    }
    return r;
  }

  private read(g: number, depth: number): [number, number][][] {
    const d = this.d, l = this.t.get('loca')!, at = (i: number): number => (this.longLoca ? d.getUint32(l + 4 * i) : 2 * d.getUint16(l + 2 * i));
    if (at(g) === at(g + 1) || depth > 4) return [];
    let o = this.t.get('glyf')! + at(g);
    const n = d.getInt16(o);
    o += 10;
    if (n < 0) {
      const out: [number, number][][] = [];
      for (let more = true; more;) {
        const f = d.getUint16(o), sub = d.getUint16(o + 2);
        o += 4;
        let dx: number, dy: number, a = 1, b = 0, c = 0, e = 1;
        if (f & 1) { dx = d.getInt16(o); dy = d.getInt16(o + 2); o += 4; } else { dx = d.getInt8(o); dy = d.getInt8(o + 1); o += 2; }
        const q = (): number => { o += 2; return d.getInt16(o - 2) / 16384; };
        if (f & 8) a = e = q(); else if (f & 64) { a = q(); e = q(); } else if (f & 128) { a = q(); b = q(); c = q(); e = q(); }
        for (const k of this.read(sub, depth + 1)) out.push(k.map(p => [a * p[0] + c * p[1] + dx, b * p[0] + e * p[1] + dy]));
        more = (f & 32) !== 0;
      }
      return out;
    }
    const ends = Array.from({ length: n }, (_, i) => d.getUint16(o + 2 * i));
    o += 2 * n;
    o += 2 + d.getUint16(o);
    const count = (ends[n - 1] ?? -1) + 1, flags: number[] = [];
    while (flags.length < count) {
      const f = d.getUint8(o++);
      flags.push(f);
      if (f & 8) for (let r = d.getUint8(o++); r > 0; r--) flags.push(f);
    }
    const axis = (short: number, same: number): number[] => {
      let v = 0;
      return flags.map(f => {
        if (f & short) { const x = d.getUint8(o++); v += f & same ? x : -x; } else if (!(f & same)) { v += d.getInt16(o); o += 2; }
        return v;
      });
    };
    const xs = axis(2, 16), ys = axis(4, 32), out: [number, number][][] = [];
    let s = 0;
    for (const e of ends) {
      const p: { x: number; y: number; on: boolean }[] = [];
      for (let i = s; i <= e; i++) {
        const cur = { x: xs[i]!, y: ys[i]!, on: (flags[i]! & 1) !== 0 }, prev = p[p.length - 1];
        if (prev && !prev.on && !cur.on) p.push({ x: (prev.x + cur.x) / 2, y: (prev.y + cur.y) / 2, on: true });
        p.push(cur);
      }
      s = e + 1;
      if (p.length < 2) continue;
      if (!p[0]!.on) { const z = p[p.length - 1]!; p.unshift(z.on ? z : { x: (z.x + p[0]!.x) / 2, y: (z.y + p[0]!.y) / 2, on: true }); }
      const c: [number, number][] = [];
      for (let i = 0; i < p.length; i++) {
        const a = p[i]!;
        if (a.on) { c.push([a.x, a.y]); continue; }
        const b = p[i - 1]!, n2 = p[(i + 1) % p.length]!;
        for (let t = 1; t < 5; t++) { const u = t / 5, w = 1 - u; c.push([w * w * b.x + 2 * w * u * a.x + u * u * n2.x, w * w * b.y + 2 * w * u * a.y + u * u * n2.y]); }
      }
      out.push(c);
    }
    return out;
  }
}
