import { MinHeap } from '../core/heap.js';
import type { SearchGraph } from './graph.js';
import type { PathResult, Sources } from './search.js';

/**
 * Customisable route planning with one overlay level. The partition depends only on the layout; `customise` turns
 * the current weights into boundary-to-boundary costs per cell, so new weights need no repartitioning.
 */
export class CustomisableRoutes {
  readonly cell: Int32Array;
  readonly cells: number;
  private readonly members: number[][];
  private readonly entry: number[][] = [];
  private readonly exit: number[][] = [];
  private clique: Float64Array[] = [];
  private weight: Float64Array;

  constructor(private readonly g: SearchGraph, cellSize = 64) {
    this.cell = new Int32Array(g.n);
    this.members = [];
    // Inertial-style recursive bisection along the wider axis.
    const split = (ids: number[]): void => {
      if (ids.length <= cellSize) {
        for (const v of ids) this.cell[v] = this.members.length;
        this.members.push(ids);
        return;
      }
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
      for (const v of ids) { x0 = Math.min(x0, g.x[v]!); x1 = Math.max(x1, g.x[v]!); y0 = Math.min(y0, g.y[v]!); y1 = Math.max(y1, g.y[v]!); }
      const c = x1 - x0 >= y1 - y0 ? g.x : g.y;
      const s = [...ids].sort((a, b) => c[a]! - c[b]! || a - b), m = s.length >> 1;
      split(s.slice(0, m)); split(s.slice(m));
    };
    if (g.n) split(Array.from({ length: g.n }, (_, i) => i));
    this.cells = this.members.length;
    const isEntry = new Uint8Array(g.n), isExit = new Uint8Array(g.n);
    for (let u = 0; u < g.n; u++) for (let k = g.first[u]!; k < g.first[u + 1]!; k++) {
      if (this.cell[u] !== this.cell[g.head[k]!]) { isExit[u] = 1; isEntry[g.head[k]!] = 1; }
    }
    for (const m of this.members) { this.entry.push(m.filter(v => isEntry[v])); this.exit.push(m.filter(v => isExit[v])); }
    this.weight = g.weight;
    this.customise(g.weight);
  }

  /** Recompute all cell cliques for new arc weights (same order as the graph's arcs). */
  customise(weight: Float64Array): void {
    if (weight.length !== this.g.m) throw new RangeError('weight count mismatch');
    this.weight = weight;
    this.clique = this.members.map((_, c) => {
      const en = this.entry[c]!, ex = this.exit[c]!, out = new Float64Array(en.length * ex.length);
      en.forEach((s, i) => {
        const d = this.local(s, c).dist;
        ex.forEach((t, j) => { out[i * ex.length + j] = d.get(t) ?? Infinity; });
      });
      return out;
    });
  }

  private local(s: number, c: number): { dist: Map<number, number>; prev: Map<number, number> } {
    const { g } = this, dist = new Map([[s, 0]]), prev = new Map<number, number>(), heap = new MinHeap();
    heap.push(0, s);
    while (heap.size) {
      const key = heap.minKey, u = heap.pop();
      if (key > dist.get(u)!) continue;
      for (let k = g.first[u]!; k < g.first[u + 1]!; k++) {
        const v = g.head[k]!, d = key + this.weight[k]!;
        if (this.cell[v] === c && d < (dist.get(v) ?? Infinity)) { dist.set(v, d); prev.set(v, u); heap.push(d, v); }
      }
    }
    return { dist, prev };
  }

  query(src: Sources, targets: readonly number[]): PathResult {
    const { g } = this, dist = new Float64Array(g.n).fill(Infinity), prev = new Int32Array(g.n).fill(-1);
    // How a state was reached: 0 by an original arc, 1 by a clique arc.
    const how = new Uint8Array(g.n), open = new Set<number>(), goal = new Set(targets), heap = new MinHeap();
    for (const [s] of src) open.add(this.cell[s]!);
    for (const t of targets) open.add(this.cell[t]!);
    for (const [s, c] of src) if (c < dist[s]!) { dist[s] = c; heap.push(c, s); }
    const pos = new Map<number, number>();
    for (const l of this.entry) l.forEach((v, i) => pos.set(v, i));
    let settled = 0;
    const done = new Uint8Array(g.n);
    while (heap.size) {
      const u = heap.pop();
      if (done[u]) continue;
      done[u] = 1;
      settled++;
      if (goal.has(u)) return { cost: dist[u]!, path: this.unpack(u, prev, how), settled };
      const c = this.cell[u]!, inside = open.has(c);
      for (let k = g.first[u]!; k < g.first[u + 1]!; k++) {
        const v = g.head[k]!;
        if (!inside && this.cell[v] === c) continue;
        const d = dist[u]! + this.weight[k]!;
        if (d < dist[v]!) { dist[v] = d; prev[v] = u; how[v] = 0; heap.push(d, v); }
      }
      if (inside) continue;
      const i = pos.get(u), ex = this.exit[c]!;
      if (i === undefined) continue;
      for (let j = 0; j < ex.length; j++) {
        const v = ex[j]!, d = dist[u]! + this.clique[c]![i * ex.length + j]!;
        if (d < dist[v]!) { dist[v] = d; prev[v] = u; how[v] = 1; heap.push(d, v); }
      }
    }
    return { cost: Infinity, path: [], settled };
  }

  private unpack(t: number, prev: Int32Array, how: Uint8Array): number[] {
    const path = [t];
    for (let v = t; prev[v]! >= 0; v = prev[v]!) {
      const u = prev[v]!;
      if (how[v]) {
        const l = this.local(u, this.cell[u]!).prev;
        for (let w = l.get(v)!; w !== u; w = l.get(w)!) path.push(w);
      }
      path.push(u);
    }
    return path.reverse();
  }
}
