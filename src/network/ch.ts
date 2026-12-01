import { MinHeap } from '../core/heap.js';
import type { SearchGraph } from './graph.js';
import type { PathResult, Sources } from './search.js';

interface Arc { to: number; w: number; /** Bypassed state, or -1 for an original arc. */ via: number }

/** Contraction hierarchy. Parallel arcs collapse to the cheapest and loops are dropped, which no shortest path needs. */
export class ContractionHierarchy {
  readonly rank: Int32Array;
  shortcuts = 0;
  private readonly up: Arc[][];
  private readonly down: Arc[][];

  /** With `now` false nothing is prepared until `prepare` has been run to its end. */
  constructor(private readonly g: SearchGraph, private readonly witnessLimit = 60, now = true) {
    const n = g.n;
    this.rank = new Int32Array(n).fill(-1);
    this.up = Array.from({ length: n }, () => []);
    this.down = Array.from({ length: n }, () => []);
    if (now) { const p = this.prepare(); while (!p.next().done); }
  }

  /** Contracts the states one by one, yielding the share done, so that a page can spread the work over many frames. */
  *prepare(): Generator<number, void, undefined> {
    const g = this.g, n = g.n;
    const fwd: Map<number, Arc>[] = Array.from({ length: n }, () => new Map()), bwd: Map<number, Arc>[] = Array.from({ length: n }, () => new Map());
    const put = (u: number, v: number, w: number, via: number): boolean => {
      const a = fwd[u]!.get(v);
      if (a && a.w <= w) return false;
      fwd[u]!.set(v, { to: v, w, via }); bwd[v]!.set(u, { to: u, w, via });
      return true;
    };
    for (let u = 0; u < n; u++) for (let k = g.first[u]!; k < g.first[u + 1]!; k++) if (g.head[k] !== u) put(u, g.head[k]!, g.weight[k]!, -1);
    const depth = new Int32Array(n);

    const dist = new Float64Array(n).fill(Infinity), touched: number[] = [], heap = new MinHeap();
    const witness = (s: number, skip: number, max: number): void => {
      for (const t of touched) dist[t] = Infinity;
      touched.length = 0;
      heap.clear();
      dist[s] = 0; touched.push(s); heap.push(0, s);
      for (let c = 0; heap.size && c < this.witnessLimit;) {
        const key = heap.minKey, u = heap.pop();
        if (key > dist[u]!) continue;
        if (key > max) break;
        c++;
        for (const a of fwd[u]!.values()) {
          if (a.to === skip) continue;
          const d = key + a.w;
          if (d < dist[a.to]!) {
            if (dist[a.to] === Infinity) touched.push(a.to);
            dist[a.to] = d; heap.push(d, a.to);
          }
        }
      }
    };
    const needed = (v: number): [number, number, number][] => {
      const out: [number, number, number][] = [];
      let maxOut = 0;
      for (const b of fwd[v]!.values()) maxOut = Math.max(maxOut, b.w);
      for (const a of bwd[v]!.values()) {
        witness(a.to, v, a.w + maxOut);
        for (const b of fwd[v]!.values()) if (b.to !== a.to && dist[b.to]! > a.w + b.w) out.push([a.to, b.to, a.w + b.w]);
      }
      return out;
    };
    const priority = (v: number): number => 2 * needed(v).length - fwd[v]!.size - bwd[v]!.size + depth[v]!;
    const pq = new MinHeap();
    for (let v = 0; v < n; v++) { if (v % 8 === 0) yield 0; pq.push(priority(v), v); }
    for (let r = 0; r < n;) {
      yield r / n;
      const v = pq.pop();
      const p = priority(v);
      if (pq.size && p > pq.minKey) { pq.push(p, v); continue; }
      for (const [u, w, c] of needed(v)) if (put(u, w, c, v)) this.shortcuts++;
      this.rank[v] = r++;
      // Remaining neighbours all rank higher.
      this.up[v] = [...fwd[v]!.values()];
      this.down[v] = [...bwd[v]!.values()];
      for (const a of this.up[v]!) { bwd[a.to]!.delete(v); depth[a.to] = Math.max(depth[a.to]!, depth[v]! + 1); }
      for (const a of this.down[v]!) { fwd[a.to]!.delete(v); depth[a.to] = Math.max(depth[a.to]!, depth[v]! + 1); }
    }
  }

  query(src: Sources, targets: readonly number[]): PathResult {
    const n = this.g.n;
    const ds = new Float64Array(n).fill(Infinity), dt = new Float64Array(n).fill(Infinity);
    const ps = new Int32Array(n).fill(-1), pt = new Int32Array(n).fill(-1);
    const hs = new MinHeap(), ht = new MinHeap();
    for (const [s, c] of src) if (c < ds[s]!) { ds[s] = c; hs.push(c, s); }
    for (const t of targets) { dt[t] = 0; ht.push(0, t); }
    let best = Infinity, meet = -1, settled = 0;
    const step = (h: MinHeap, d: Float64Array, o: Float64Array, p: Int32Array, arcs: Arc[][], back: Arc[][]): void => {
      const key = h.minKey, u = h.pop();
      if (key > d[u]!) return;
      settled++;
      if (key + o[u]! < best) { best = key + o[u]!; meet = u; }
      // Stall when a higher state already reaches u more cheaply.
      for (const a of back[u]!) if (d[a.to]! + a.w < key) return;
      for (const a of arcs[u]!) {
        const c = key + a.w;
        if (c < d[a.to]!) { d[a.to] = c; p[a.to] = u; h.push(c, a.to); }
      }
    };
    while ((hs.size && hs.minKey < best) || (ht.size && ht.minKey < best)) {
      if (hs.size && hs.minKey < best && (!ht.size || hs.minKey <= ht.minKey || ht.minKey >= best)) step(hs, ds, dt, ps, this.up, this.down);
      else step(ht, dt, ds, pt, this.down, this.up);
    }
    if (meet < 0) return { cost: Infinity, path: [], settled };
    const chain: number[] = [];
    for (let v = meet; v >= 0; v = ps[v]!) chain.push(v);
    chain.reverse();
    for (let v = pt[meet]!; v >= 0; v = pt[v]!) chain.push(v);
    const path = [chain[0]!];
    for (let i = 0; i + 1 < chain.length; i++) this.expand(chain[i]!, chain[i + 1]!, path);
    return { cost: best, path, settled };
  }

  private expand(u: number, v: number, out: number[]): void {
    const a = this.rank[u]! < this.rank[v]! ? this.up[u]!.find(x => x.to === v)! : this.down[v]!.find(x => x.to === u)!;
    if (a.via < 0) { out.push(v); return; }
    this.expand(u, a.via, out);
    this.expand(a.via, v, out);
  }
}
