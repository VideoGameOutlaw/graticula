import { deflateSync } from 'node:zlib';
import { parseColour } from '../../src/render/style.js';
import type { Font } from './ttf.js';

type P = [number, number];
interface Sub { pts: P[]; closed: boolean }

class PathData {
  subs: Sub[] = [];
  private cur: Sub | null = null;
  moveTo(x: number, y: number): void { this.cur = { pts: [[x, y]], closed: false }; this.subs.push(this.cur); }
  lineTo(x: number, y: number): void { if (!this.cur || this.cur.closed) this.moveTo(...(this.cur ? this.cur.pts[0]! : ([x, y] as P))); this.cur!.pts.push([x, y]); }
  closePath(): void { if (this.cur) this.cur.closed = true; }
  rect(x: number, y: number, w: number, h: number): void { this.moveTo(x, y); this.lineTo(x + w, y); this.lineTo(x + w, y + h); this.lineTo(x, y + h); this.closePath(); }
  arc(x: number, y: number, r: number, a0: number, a1: number): void {
    const n = 40, full = Math.min(2 * Math.PI, a1 - a0);
    for (let i = 0; i <= n; i++) {
      const a = a0 + (full * i) / n, q: P = [x + r * Math.cos(a), y + r * Math.sin(a)];
      if (i === 0 && (!this.cur || this.cur.closed)) this.moveTo(...q); else if (i === 0 && this.cur!.pts.length) this.lineTo(...q); else this.lineTo(...q);
    }
  }
}

export class SoftPath2D extends PathData {}

type M = [number, number, number, number, number, number];
interface State { m: M; fill: string; stroke: string; lw: number; alpha: number; dash: number[]; font: string; align: string; base: string; clip: Float32Array | null }

/** A software 2-D context covering what the workbench uses, so pages can be drawn and inspected without a browser. */
export class SoftCanvas {
  width = 300;
  height = 150;
  px = new Float32Array(0);
  private w = 0;
  private h = 0;
  ops = 0;
  constructor(readonly font: Font | null = null) {}

  getContext(): SoftContext { return (this.ctx ??= new SoftContext(this)); }
  private ctx: SoftContext | null = null;

  ensure(): void {
    if (this.w === this.width && this.h === this.height) return;
    this.w = this.width; this.h = this.height;
    this.px = new Float32Array(this.w * this.h * 4);
  }

  png(): Buffer {
    this.ensure();
    const { w, h } = this, raw = Buffer.alloc((w * 3 + 1) * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = 4 * (y * w + x), a = this.px[i + 3]!;
      for (let c = 0; c < 3; c++) raw[y * (w * 3 + 1) + 1 + 3 * x + c] = Math.round(Math.max(0, Math.min(255, this.px[i + c]! + 255 * (1 - a))));
    }
    const crcT = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
    const chunk = (t: string, d: Buffer): Buffer => {
      const b = Buffer.concat([Buffer.from(t), d]);
      let c = 0xffffffff;
      for (const v of b) c = crcT[(c ^ v) & 255]! ^ (c >>> 8);
      const o = Buffer.alloc(12 + d.length);
      o.writeUInt32BE(d.length, 0); b.copy(o, 4); o.writeUInt32BE((c ^ 0xffffffff) >>> 0, 8 + d.length);
      return o;
    };
    const ih = Buffer.alloc(13);
    ih.writeUInt32BE(w, 0); ih.writeUInt32BE(h, 4); ih[8] = 8; ih[9] = 2;
    return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ih), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
  }
}

export class SoftContext {
  fillStyle = '#000'; strokeStyle = '#000'; lineWidth = 1; globalAlpha = 1; font = '10px serif'; textAlign = 'left'; textBaseline = 'alphabetic';
  lineJoin = 'miter'; lineCap = 'butt'; imageSmoothingEnabled = true;
  private m: M = [1, 0, 0, 1, 0, 0];
  private dash: number[] = [];
  private path = new PathData();
  private clipMask: Float32Array | null = null;
  private readonly stack: State[] = [];
  constructor(readonly canvas: SoftCanvas) {}

  save(): void { this.stack.push({ m: [...this.m], fill: this.fillStyle, stroke: this.strokeStyle, lw: this.lineWidth, alpha: this.globalAlpha, dash: [...this.dash], font: this.font, align: this.textAlign, base: this.textBaseline, clip: this.clipMask }); }
  restore(): void {
    const s = this.stack.pop();
    if (!s) throw new Error('restore without save');
    this.m = s.m; this.fillStyle = s.fill; this.strokeStyle = s.stroke; this.lineWidth = s.lw; this.globalAlpha = s.alpha; this.dash = s.dash; this.font = s.font; this.textAlign = s.align; this.textBaseline = s.base; this.clipMask = s.clip;
  }
  get depth(): number { return this.stack.length; }
  setTransform(a: number, b: number, c: number, d: number, e: number, f: number): void { this.m = [a, b, c, d, e, f]; }
  private mul(n: M): void { const [a, b, c, d, e, f] = this.m; this.m = [a * n[0] + c * n[1], b * n[0] + d * n[1], a * n[2] + c * n[3], b * n[2] + d * n[3], a * n[4] + c * n[5] + e, b * n[4] + d * n[5] + f]; }
  translate(x: number, y: number): void { this.mul([1, 0, 0, 1, x, y]); }
  rotate(t: number): void { const c = Math.cos(t), s = Math.sin(t); this.mul([c, s, -s, c, 0, 0]); }
  setLineDash(d: number[]): void { this.dash = d; }
  beginPath(): void { this.path = new PathData(); }
  moveTo(x: number, y: number): void { this.path.moveTo(x, y); }
  lineTo(x: number, y: number): void { this.path.lineTo(x, y); }
  closePath(): void { this.path.closePath(); }
  arc(x: number, y: number, r: number, a: number, b: number): void { this.path.arc(x, y, r, a, b); }
  rect(x: number, y: number, w: number, h: number): void { this.path.rect(x, y, w, h); }

  private t(p: P): P { const [a, b, c, d, e, f] = this.m; return [a * p[0] + c * p[1] + e, b * p[0] + d * p[1] + f]; }
  private device(p: PathData): P[][] { return p.subs.map(s => s.pts.map(q => this.t(q))); }

  fill(a?: SoftPath2D | string, rule?: string): void {
    const p = a instanceof PathData ? a : this.path, r = typeof a === 'string' ? a : rule;
    this.raster(this.device(p), r === 'evenodd', this.fillStyle);
  }
  stroke(p: SoftPath2D = this.path as SoftPath2D): void { this.raster(this.outline(p), false, this.strokeStyle); }
  fillRect(x: number, y: number, w: number, h: number): void { const p = new PathData(); p.rect(x, y, w, h); this.raster(this.device(p), false, this.fillStyle); }
  strokeRect(x: number, y: number, w: number, h: number): void { const p = new PathData(); p.rect(x, y, w, h); this.raster(this.outline(p), false, this.strokeStyle); }
  clearRect(): void { this.canvas.ensure(); this.canvas.px.fill(0); }
  clip(rule?: string): void {
    this.canvas.ensure();
    const cov = this.coverage(this.device(this.path), rule === 'evenodd');
    if (this.clipMask) for (let i = 0; i < cov.length; i++) cov[i]! *= this.clipMask[i]!;
    this.clipMask = cov;
  }

  private outline(p: PathData): P[][] {
    const s = Math.sqrt(Math.abs(this.m[0] * this.m[3] - this.m[1] * this.m[2])), hw = Math.max(0.35, (this.lineWidth * s) / 2), out: P[][] = [];
    const dash = this.dash.map(d => d * s), total = dash.reduce((a, b) => a + b, 0);
    for (const sub of p.subs) {
      const pts = sub.pts.map(q => this.t(q)).filter(q => Number.isFinite(q[0]) && Number.isFinite(q[1]));
      if (sub.closed && pts.length) pts.push(pts[0]!);
      let pieces: P[][] = [pts];
      if (total > 0) {
        pieces = [];
        let k = 0, left = dash[0]!, on = true, cur: P[] = pts.length ? [pts[0]!] : [];
        for (let i = 0; i + 1 < pts.length; i++) {
          const a = pts[i]!, b = pts[i + 1]!, l = Math.hypot(b[0] - a[0], b[1] - a[1]);
          let d = 0;
          while (l - d > left) {
            d += left;
            const q: P = [a[0] + ((b[0] - a[0]) * d) / l, a[1] + ((b[1] - a[1]) * d) / l];
            if (on) { cur.push(q); pieces.push(cur); }
            on = !on; k = (k + 1) % dash.length; left = Math.max(0.2, dash[k]!); cur = on ? [q] : [];
          }
          left -= l - d;
          if (on) cur.push(b);
        }
        if (on && cur.length > 1) pieces.push(cur);
      }
      for (const q of pieces) for (let i = 0; i < q.length; i++) {
        const a = q[i]!, b = q[i + 1];
        if (hw > 0.8 && i > 0 && i + 1 < q.length) out.push(Array.from({ length: 10 }, (_, k) => [a[0] + hw * Math.cos(k * 0.6283), a[1] + hw * Math.sin(k * 0.6283)] as P));
        if (!b) continue;
        const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
        if (l < 1e-9) continue;
        const nx = (-(b[1] - a[1]) / l) * hw, ny = ((b[0] - a[0]) / l) * hw;
        out.push([[a[0] - nx, a[1] - ny], [b[0] - nx, b[1] - ny], [b[0] + nx, b[1] + ny], [a[0] + nx, a[1] + ny]]);
      }
    }
    return out;
  }

  private coverage(polys: P[][], evenodd: boolean): Float32Array {
    const { width: w, height: h } = this.canvas, cov = new Float32Array(w * h), S = 3;
    const buckets = new Map<number, [number, number, number, number, number][]>();
    for (const p of polys) for (let i = 0; i < p.length; i++) {
      let [ax, ay] = p[i]!, [bx, by] = p[(i + 1) % p.length]!, dir = 1;
      if (!Number.isFinite(ax + ay + bx + by) || ay === by) continue;
      if (ay > by) { [ax, ay, bx, by] = [bx, by, ax, ay]; dir = -1; }
      const r0 = Math.max(0, Math.ceil(ay * S - 0.5)), r1 = Math.min(h * S - 1, Math.ceil(by * S - 0.5) - 1);
      for (let r = r0; r <= r1; r++) {
        const x = ax + ((bx - ax) * ((r + 0.5) / S - ay)) / (by - ay);
        const b = buckets.get(r);
        if (b) b.push([x, dir, 0, 0, 0]); else buckets.set(r, [[x, dir, 0, 0, 0]]);
      }
    }
    for (const [r, xs] of buckets) {
      xs.sort((a, b) => a[0] - b[0]);
      const o = Math.floor(r / S) * w;
      let wind = 0;
      for (let i = 0; i + 1 < xs.length; i++) {
        wind += evenodd ? 1 : xs[i]![1];
        if (evenodd ? wind % 2 === 0 : wind === 0) continue;
        const x0 = Math.max(0, xs[i]![0]), x1 = Math.min(w, xs[i + 1]![0]);
        if (x1 <= x0) continue;
        const a = Math.floor(x0), b = Math.min(w - 1, Math.floor(x1));
        if (a === b) cov[o + a]! += (x1 - x0) / S;
        else {
          cov[o + a]! += (a + 1 - x0) / S;
          for (let k = a + 1; k < b; k++) cov[o + k]! += 1 / S;
          cov[o + b]! += (x1 - b) / S;
        }
      }
    }
    return cov;
  }

  private raster(polys: P[][], evenodd: boolean, style: string): void {
    this.canvas.ensure();
    this.canvas.ops++;
    const c = parseColour(style);
    if (!c) throw new Error(`bad colour ${style}`);
    const cov = this.coverage(polys, evenodd), { px } = this.canvas, k = c[3] * this.globalAlpha;
    for (let i = 0; i < cov.length; i++) {
      let a = Math.min(1, cov[i]!) * k;
      if (a <= 0) continue;
      if (this.clipMask) a *= this.clipMask[i]!;
      const o = 4 * i;
      for (let j = 0; j < 3; j++) px[o + j] = px[o + j]! * (1 - a) + c[j]! * a;
      px[o + 3] = px[o + 3]! * (1 - a) + a;
    }
  }

  private size(): number { return Number(/([\d.]+)px/.exec(this.font)?.[1] ?? 10); }
  measureText(t: string): { width: number } {
    const f = this.canvas.font, s = this.size();
    if (!f) return { width: t.length * s * 0.5 };
    return { width: ([...t].reduce((w, ch) => w + f.outline(f.glyph(ch.codePointAt(0)!)).advance, 0) * s) / f.unitsPerEm };
  }

  private textPaths(t: string, x: number, y: number): PathData {
    const p = new PathData(), f = this.canvas.font, s = this.size(), w = this.measureText(t).width;
    if (this.textAlign === 'center') x -= w / 2;
    if (this.textBaseline === 'middle') y += s * 0.3;
    if (!f) { p.rect(x, y - s * 0.55, w, s * 0.55); return p; }
    const k = s / f.unitsPerEm;
    for (const ch of t) {
      const o = f.outline(f.glyph(ch.codePointAt(0)!));
      for (const c of o.contours) { c.forEach((q, i) => { if (i) p.lineTo(x + q[0] * k, y - q[1] * k); else p.moveTo(x + q[0] * k, y - q[1] * k); }); p.closePath(); }
      x += o.advance * k;
    }
    return p;
  }
  fillText(t: string, x: number, y: number): void { this.raster(this.device(this.textPaths(t, x, y)), false, this.fillStyle); }
  strokeText(t: string, x: number, y: number): void { const d = this.dash; this.dash = []; this.raster(this.outline(this.textPaths(t, x, y)), false, this.strokeStyle); this.dash = d; }

  createImageData(w: number, h: number): { width: number; height: number; data: Uint8ClampedArray } { return { width: w, height: h, data: new Uint8ClampedArray(4 * w * h) }; }
  putImageData(im: { data: Uint8ClampedArray }): void {
    this.canvas.ensure();
    for (let i = 0; i < im.data.length; i += 4) {
      const a = im.data[i + 3]! / 255;
      for (let j = 0; j < 3; j++) this.canvas.px[i + j] = im.data[i + j]! * a;
      this.canvas.px[i + 3] = a;
    }
  }
  drawImage(src: { canvas(): SoftCanvas }, x: number, y: number, w: number, h: number): void {
    const im = src.canvas();
    this.canvas.ensure();
    const a = this.t([x, y]), b = this.t([x + w, y + h]), { width: W, height: H, px } = this.canvas;
    const at = (u: number, v: number, j: number): number => im.px[4 * (Math.max(0, Math.min(im.height - 1, v)) * im.width + Math.max(0, Math.min(im.width - 1, u))) + j]!;
    for (let Y = Math.max(0, Math.floor(a[1])); Y < Math.min(H, b[1]); Y++) for (let X = Math.max(0, Math.floor(a[0])); X < Math.min(W, b[0]); X++) {
      const u = ((X + 0.5 - a[0]) / (b[0] - a[0])) * im.width - 0.5, v = ((Y + 0.5 - a[1]) / (b[1] - a[1])) * im.height - 0.5, i = Math.floor(u), k = Math.floor(v), s = u - i, t = v - k, o = 4 * (Y * W + X);
      const q = [0, 1, 2, 3].map(j => (at(i, k, j) * (1 - s) + at(i + 1, k, j) * s) * (1 - t) + (at(i, k + 1, j) * (1 - s) + at(i + 1, k + 1, j) * s) * t);
      for (let j = 0; j < 4; j++) px[o + j] = px[o + j]! * (1 - q[3]!) + q[j]!;
    }
  }
}
