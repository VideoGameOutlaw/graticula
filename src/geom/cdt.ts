import { incircle, orient } from './predicates.js';
import type { Polygon, Pt } from './types.js';
import { openRing } from './types.js';

/** Hilbert position of (x, y) on a 2^16 grid, used to insert nearby points one after another. */
export function hilbert16(x: number, y: number): number {
  let d = 0;
  for (let s = 32768; s > 0; s >>= 1) {
    const rx = x & s ? 1 : 0, ry = y & s ? 1 : 0;
    d = d * 4 + ((3 * rx) ^ ry);
    if (ry === 0) {
      if (rx === 1) { x = 65535 - x; y = 65535 - y; }
      const t = x; x = y; y = t;
    }
  }
  return d;
}

/**
 * Constrained Delaunay triangulation. Points go in by Bowyer-Watson with a ghost vertex standing for
 * infinity, so no artificial bounding triangle distorts the hull; constraints are recovered by flips.
 */
export class Triangulation {
  readonly x: number[] = [];
  readonly y: number[] = [];
  /** Vertex ids, three per triangle, counter-clockwise; the ghost is -1 and deleted triangles are -2. */
  readonly tri: number[] = [];
  /** Neighbour across from each corner. */
  readonly nbr: number[] = [];
  private readonly fixed = new Set<number>();
  private readonly free: number[] = [];
  private last = 0;
  /** Maps each input point to its vertex (duplicates share one). */
  readonly vertexOf: number[];

  constructor(points: readonly Pt[]) {
    const n = points.length;
    this.vertexOf = new Array<number>(n).fill(-1);
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const [x, y] of points) {
      if (!Number.isFinite(x) || !Number.isFinite(y)) throw new RangeError('coordinates must be finite');
      x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
    }
    const w = Math.max(x1 - x0, y1 - y0) || 1;
    const h = points.map(p => hilbert16(Math.floor(((p[0] - x0) / w) * 65535), Math.floor(((p[1] - y0) / w) * 65535)));
    const order = points.map((_, i) => i).sort((a, b) => h[a]! - h[b]!);
    const known = new Map<string, number>();
    for (const i of order) {
      const k = `${points[i]![0] + 0},${points[i]![1] + 0}`;
      let v = known.get(k);
      if (v === undefined) {
        v = this.x.length;
        known.set(k, v);
        this.x.push(points[i]![0]); this.y.push(points[i]![1]);
      }
      this.vertexOf[i] = v;
    }
    const m = this.x.length;
    let c = 2;
    while (c < m && orient(this.x[0]!, this.y[0]!, this.x[1]!, this.y[1]!, this.x[c]!, this.y[c]!) === 0) c++;
    if (c >= m) return; // Fewer than three points, or all collinear: no triangles.
    const [a, b] = orient(this.x[0]!, this.y[0]!, this.x[1]!, this.y[1]!, this.x[c]!, this.y[c]!) > 0 ? [0, 1] : [1, 0];
    this.tri.push(a, b, c, b, a, -1, c, b, -1, a, c, -1);
    this.nbr.push(2, 3, 1, 3, 2, 0, 1, 3, 0, 2, 1, 0);
    for (let v = 2; v < m; v++) if (v !== c) this.insert(v);
  }

  get triangleCount(): number { return this.tri.length / 3; }
  private o(a: number, b: number, c: number): number {
    return orient(this.x[a]!, this.y[a]!, this.x[b]!, this.y[b]!, this.x[c]!, this.y[c]!);
  }

  /** Is v strictly inside the (possibly infinite) circumcircle of triangle t? */
  private inCircle(t: number, v: number): boolean {
    const a = this.tri[3 * t]!, b = this.tri[3 * t + 1]!, c = this.tri[3 * t + 2]!;
    if (c === -1 || a === -1 || b === -1) {
      const [p, q] = c === -1 ? [a, b] : a === -1 ? [b, c] : [c, a];
      const s = this.o(p, q, v);
      if (s !== 0) return s > 0;
      const x = this.x[v]!, y = this.y[v]!;
      const dot = (x - this.x[p]!) * (x - this.x[q]!) + (y - this.y[p]!) * (y - this.y[q]!);
      return dot < 0;
    }
    return incircle(this.x[a]!, this.y[a]!, this.x[b]!, this.y[b]!, this.x[c]!, this.y[c]!, this.x[v]!, this.y[v]!) > 0;
  }

  private locate(v: number): number {
    let t = this.last;
    if (this.tri[3 * t] === -2) t = this.tri.findIndex((x, i) => i % 3 === 0 && x !== -2) / 3;
    for (let steps = 0; steps < this.tri.length + 10; steps++) {
      const k = [this.tri[3 * t]!, this.tri[3 * t + 1]!, this.tri[3 * t + 2]!];
      const g = k.indexOf(-1);
      if (g >= 0) {
        if (this.inCircle(t, v)) return t;
        const s = this.o(k[(g + 1) % 3]!, k[(g + 2) % 3]!, v);
        // Collinear with this hull edge but beyond it: slide along the hull. Otherwise step inside.
        t = s === 0 ? this.nbr[3 * t + ((g + (this.nearer(k[(g + 2) % 3]!, k[(g + 1) % 3]!, v) ? 1 : 2) ) % 3)]! : this.nbr[3 * t + g]!;
        continue;
      }
      let moved = false;
      const off = steps % 3;
      for (let j = 0; j < 3; j++) {
        const i = (j + off) % 3;
        if (this.o(k[(i + 1) % 3]!, k[(i + 2) % 3]!, v) < 0) { t = this.nbr[3 * t + i]!; moved = true; break; }
      }
      if (!moved) return t;
    }
    throw new Error('point location did not terminate');
  }

  private nearer(p: number, q: number, v: number): boolean {
    const d = (u: number): number => (this.x[u]! - this.x[v]!) ** 2 + (this.y[u]! - this.y[v]!) ** 2;
    return d(p) < d(q);
  }

  private insert(v: number): void {
    const t0 = this.locate(v);
    const bad = [t0], isBad = new Set<number>(bad);
    for (let i = 0; i < bad.length; i++) {
      for (let k = 0; k < 3; k++) {
        const n = this.nbr[3 * bad[i]! + k]!;
        if (!isBad.has(n) && this.inCircle(n, v)) { isBad.add(n); bad.push(n); }
      }
    }
    // Boundary of the cavity, keyed by its first vertex.
    const rim: { a: number; b: number; out: number; slot: number }[] = [];
    for (const t of bad) for (let k = 0; k < 3; k++) {
      const n = this.nbr[3 * t + k]!;
      if (isBad.has(n)) continue;
      const a = this.tri[3 * t + ((k + 1) % 3)]!, b = this.tri[3 * t + ((k + 2) % 3)]!;
      const s = [0, 1, 2].find(i => this.nbr[3 * n + i] === t && this.tri[3 * n + i] !== a && this.tri[3 * n + i] !== b)!;
      rim.push({ a, b, out: n, slot: s });
    }
    for (const t of bad) { this.tri[3 * t] = -2; this.free.push(t); }
    const first = new Map<number, number>(), made: number[] = [];
    for (const r of rim) {
      let t = this.free.pop();
      if (t === undefined) { t = this.tri.length / 3; this.tri.push(0, 0, 0); this.nbr.push(0, 0, 0); }
      this.tri[3 * t] = r.a; this.tri[3 * t + 1] = r.b; this.tri[3 * t + 2] = v;
      this.nbr[3 * t + 2] = r.out; this.nbr[3 * r.out + r.slot] = t;
      first.set(r.a, t); made.push(t);
    }
    for (const t of made) {
      const n = first.get(this.tri[3 * t + 1]!)!;
      this.nbr[3 * t] = n;
      this.nbr[3 * n + 1] = t;
    }
    this.last = made[0]!;
  }

  private ekey(a: number, b: number): number { return Math.min(a, b) * this.x.length + Math.max(a, b); }
  isConstrained(a: number, b: number): boolean { return this.fixed.has(this.ekey(a, b)); }

  private around(a: number): number[] {
    const res: number[] = [];
    let t = this.star![a]!;
    if (t < 0 || ![0, 1, 2].some(k => this.tri[3 * t + k] === a)) t = this.tri.indexOf(a) / 3 | 0;
    const s = t;
    do {
      res.push(t);
      const k = [0, 1, 2].find(i => this.tri[3 * t + i] === a)!;
      t = this.nbr[3 * t + ((k + 1) % 3)]!;
    } while (t !== s);
    return res;
  }

  private star: number[] | null = null;

  /** Force the edge between two vertices. Throws if it would cross an existing constraint. */
  constrain(a: number, b: number): void {
    if (a === b) return;
    if (!this.star) {
      this.star = new Array<number>(this.x.length).fill(-1);
      this.tri.forEach((v, i) => { if (v >= 0 && this.tri[i - (i % 3)] !== -2) this.star![v] = (i / 3) | 0; });
    }
    const crossed: [number, number][] = [];
    let t = -1, slot = -1;
    for (const u of this.around(a)) {
      const k = [0, 1, 2].find(i => this.tri[3 * u + i] === a)!;
      const p = this.tri[3 * u + ((k + 1) % 3)]!, q = this.tri[3 * u + ((k + 2) % 3)]!;
      if (p === b || q === b) { this.fixed.add(this.ekey(a, b)); return; }
      if (p === -1 || q === -1) continue;
      const op = this.o(a, b, p), oq = this.o(a, b, q);
      for (const [w, ow] of [[p, op], [q, oq]] as const) {
        if (ow === 0 && this.ahead(a, b, w)) { this.constrain(a, w); this.constrain(w, b); return; }
      }
      if (op < 0 && oq > 0) { t = u; slot = k; break; }
    }
    if (t < 0) throw new Error('constraint start not found');
    for (;;) {
      const p = this.tri[3 * t + ((slot + 1) % 3)]!, q = this.tri[3 * t + ((slot + 2) % 3)]!;
      if (this.isConstrained(p, q)) throw new RangeError('constraints cross; node the input first');
      crossed.push([p, q]);
      const n = this.nbr[3 * t + slot]!;
      const k = [0, 1, 2].find(i => this.tri[3 * n + i] !== p && this.tri[3 * n + i] !== q)!, v = this.tri[3 * n + k]!;
      if (v === b) break;
      const s = this.o(a, b, v);
      if (s === 0) { this.constrain(a, v); this.constrain(v, b); return; }
      // Leave through the edge whose ends lie on different sides.
      slot = s > 0 ? [0, 1, 2].find(i => this.tri[3 * n + i] === q)! : [0, 1, 2].find(i => this.tri[3 * n + i] === p)!;
      t = n;
    }
    const made: [number, number][] = [];
    let guard = crossed.length * crossed.length * 4 + 100;
    while (crossed.length) {
      if (guard-- < 0) throw new Error('constraint recovery did not terminate');
      const [p, q] = crossed.shift()!;
      const f = this.flip(p, q, true);
      if (!f) { crossed.push([p, q]); continue; }
      const [c, d] = f;
      if ((c === a && d === b) || (c === b && d === a)) continue;
      if (c !== a && c !== b && d !== a && d !== b && this.o(a, b, c) * this.o(a, b, d) < 0) crossed.push([c, d]);
      else made.push([c, d]);
    }
    this.fixed.add(this.ekey(a, b));
    for (let again = true; again;) {
      again = false;
      for (let i = 0; i < made.length; i++) {
        const [p, q] = made[i]!;
        if (this.isConstrained(p, q)) continue;
        const e = this.edge(p, q);
        if (!e) continue;
        const { t: u, c, d } = e;
        if (c < 0 || d < 0 || !this.inCircle(u, d)) continue;
        const f = this.flip(p, q, true);
        if (f) { made[i] = f; again = true; }
      }
    }
  }

  private ahead(a: number, b: number, w: number): boolean {
    return (this.x[w]! - this.x[a]!) * (this.x[b]! - this.x[a]!) + (this.y[w]! - this.y[a]!) * (this.y[b]! - this.y[a]!) > 0;
  }

  /** The two triangles on edge pq and their far corners. */
  private edge(p: number, q: number): { t: number; n: number; c: number; d: number } | null {
    for (const t of this.around(p)) {
      const k = [0, 1, 2].find(i => this.tri[3 * t + i] === p)!;
      if (this.tri[3 * t + ((k + 1) % 3)] !== q) continue;
      const n = this.nbr[3 * t + ((k + 2) % 3)]!;
      const j = [0, 1, 2].find(i => this.tri[3 * n + i] !== p && this.tri[3 * n + i] !== q)!;
      return { t, n, c: this.tri[3 * t + ((k + 2) % 3)]!, d: this.tri[3 * n + j]! };
    }
    return null;
  }

  private flip(p: number, q: number, convexOnly: boolean): [number, number] | null {
    const e = this.edge(p, q);
    if (!e || e.c < 0 || e.d < 0) return null;
    const { t, n, c, d } = e;
    if (convexOnly && !(this.o(c, d, p) * this.o(c, d, q) < 0)) return null;
    const at = (u: number, v: number): number => 3 * u + [0, 1, 2].find(i => this.tri[3 * u + i] === v)!;
    // t = (p, q, c), n = (q, p, d). Outer neighbours:
    const nqc = this.nbr[at(t, p)]!, ncp = this.nbr[at(t, q)]!, npd = this.nbr[at(n, q)]!, ndq = this.nbr[at(n, p)]!;
    const relink = (o: number, from: number, to: number, u: number, v: number): void => {
      for (let i = 0; i < 3; i++) {
        if (this.nbr[3 * o + i] === from && this.tri[3 * o + i] !== u && this.tri[3 * o + i] !== v) { this.nbr[3 * o + i] = to; return; }
      }
    };
    relink(npd, n, t, p, d);
    relink(nqc, t, n, q, c);
    this.tri.splice(3 * t, 3, p, d, c); this.nbr.splice(3 * t, 3, n, ncp, npd);
    this.tri.splice(3 * n, 3, d, q, c); this.nbr.splice(3 * n, 3, nqc, t, ndq);
    for (const v of [p, d, c]) this.star![v] = t;
    this.star![q] = n;
    return [c, d];
  }

  /** Real triangles as vertex triples. */
  triangles(): [number, number, number][] {
    const out: [number, number, number][] = [];
    for (let t = 0; t < this.tri.length; t += 3) {
      const a = this.tri[t]!, b = this.tri[t + 1]!, c = this.tri[t + 2]!;
      if (a >= 0 && b >= 0 && c >= 0) out.push([a, b, c]);
    }
    return out;
  }

  /** Triangles at odd constraint depth, counted inwards from infinity. */
  insideTriangles(): [number, number, number][] {
    const nT = this.triangleCount, depth = new Int32Array(nT).fill(-1);
    const queue: number[] = [];
    for (let t = 0; t < nT; t++) {
      if (this.tri[3 * t] === -2) continue;
      if ([0, 1, 2].some(k => this.tri[3 * t + k] === -1)) { depth[t] = 0; queue.push(t); }
    }
    // Breadth-first by depth parity: crossing a constraint toggles inside/outside.
    for (let i = 0; i < queue.length; i++) {
      const t = queue[i]!;
      for (let k = 0; k < 3; k++) {
        const n = this.nbr[3 * t + k]!;
        if (depth[n] !== -1) continue;
        const a = this.tri[3 * t + ((k + 1) % 3)]!, b = this.tri[3 * t + ((k + 2) % 3)]!;
        depth[n] = a >= 0 && b >= 0 && this.isConstrained(a, b) ? depth[t]! ^ 1 : depth[t]!;
        queue.push(n);
      }
    }
    const out: [number, number, number][] = [];
    for (let t = 0; t < nT; t++) {
      if (depth[t] === 1) out.push([this.tri[3 * t]!, this.tri[3 * t + 1]!, this.tri[3 * t + 2]!]);
    }
    return out;
  }

  /** Delaunay neighbours of every vertex. */
  neighbours(): number[][] {
    const s = this.x.map(() => new Set<number>());
    for (const [a, b, c] of this.triangles()) {
      s[a]!.add(b).add(c); s[b]!.add(a).add(c); s[c]!.add(a).add(b);
    }
    return s.map(q => [...q]);
  }
}

/** Triangulate a polygon with holes; returns triangles as coordinates. */
export function triangulatePolygon(p: Polygon): [Pt, Pt, Pt][] {
  const pts = p.flatMap(r => [...openRing(r)]);
  const t = new Triangulation(pts);
  let o = 0;
  for (const r0 of p) {
    const n = openRing(r0).length;
    for (let i = 0; i < n; i++) t.constrain(t.vertexOf[o + i]!, t.vertexOf[o + ((i + 1) % n)]!);
    o += n;
  }
  const at = (v: number): Pt => [t.x[v]!, t.y[v]!];
  return t.insideTriangles().map(f => [at(f[0]), at(f[1]), at(f[2])]);
}
