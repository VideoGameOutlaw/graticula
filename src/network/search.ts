import { MinHeap } from '../core/heap.js';
import type { SearchGraph } from './graph.js';

export type Sources = readonly (readonly [state: number, cost: number])[];

export interface PathResult {
  cost: number;
  /** States from source to target; empty when unreachable. */
  path: number[];
  settled: number;
  /** Order in which states were settled, when requested. */
  trace?: number[];
}

const NONE: PathResult = { cost: Infinity, path: [], settled: 0 };

function unwind(prev: Int32Array, t: number): number[] {
  const p: number[] = [];
  for (let v = t; v >= 0; v = prev[v]!) p.push(v);
  return p.reverse();
}

/** Full one-to-all distances (bounded by `limit`). */
export function distances(g: SearchGraph, src: Sources, limit = Infinity): { dist: Float64Array; prev: Int32Array; order: number[] } {
  const dist = new Float64Array(g.n).fill(Infinity), prev = new Int32Array(g.n).fill(-1), done = new Uint8Array(g.n), order: number[] = [];
  const heap = new MinHeap();
  for (const [s, c] of src) if (c < dist[s]!) { dist[s] = c; heap.push(c, s); }
  while (heap.size) {
    const key = heap.minKey, u = heap.pop();
    if (done[u] || key > limit) continue;
    done[u] = 1;
    order.push(u);
    for (let k = g.first[u]!; k < g.first[u + 1]!; k++) {
      const v = g.head[k]!, d = dist[u]! + g.weight[k]!;
      if (d < dist[v]!) { dist[v] = d; prev[v] = u; heap.push(d, v); }
    }
  }
  return { dist, prev, order };
}

/** Best-first search with a potential. A zero potential gives Dijkstra; a consistent one gives A*. */
export function search(g: SearchGraph, src: Sources, targets: readonly number[], potential: ((v: number) => number) | null = null,
  keepTrace = false): PathResult {
  const dist = new Float64Array(g.n).fill(Infinity), prev = new Int32Array(g.n).fill(-1), done = new Uint8Array(g.n);
  const goal = new Set(targets), heap = new MinHeap(), h = potential ?? (() => 0);
  const trace: number[] = [];
  for (const [s, c] of src) if (c < dist[s]!) { dist[s] = c; heap.push(c + h(s), s); }
  let settled = 0;
  while (heap.size) {
    const u = heap.pop();
    if (done[u]) continue;
    done[u] = 1;
    settled++;
    if (keepTrace) trace.push(u);
    if (goal.has(u)) return { cost: dist[u]!, path: unwind(prev, u), settled, ...(keepTrace ? { trace } : {}) };
    for (let k = g.first[u]!; k < g.first[u + 1]!; k++) {
      const v = g.head[k]!, d = dist[u]! + g.weight[k]!;
      if (d < dist[v]!) { dist[v] = d; prev[v] = u; heap.push(d + h(v), v); }
    }
  }
  return { ...NONE, settled, ...(keepTrace ? { trace } : {}) };
}

export const dijkstra = (g: SearchGraph, s: Sources, t: readonly number[], trace = false): PathResult => search(g, s, t, null, trace);

/** A* with the straight-line time at the network's top speed. */
export function astar(g: SearchGraph, s: Sources, t: readonly number[], maxSpeed: number, trace = false): PathResult {
  if (!t.length) return { ...NONE };
  const tx = g.x[t[0]!]!, ty = g.y[t[0]!]!;
  // A hair below the bound, so rounding cannot make it inconsistent.
  const k = (1 - 1e-12) / maxSpeed;
  return search(g, s, t, v => Math.hypot(g.x[v]! - tx, g.y[v]! - ty) * k, trace);
}

/** Landmark distances for ALT. */
export class Landmarks {
  readonly from: Float64Array[] = [];
  readonly to: Float64Array[] = [];
  readonly nodes: number[] = [];

  constructor(private readonly g: SearchGraph, count: number) {
    const rev = g.reversed();
    let next = 0;
    const score = new Float64Array(g.n).fill(Infinity);
    for (let i = 0; i < Math.min(count, g.n); i++) {
      const f = distances(g, [[next, 0]]).dist, t = distances(rev, [[next, 0]]).dist;
      this.from.push(f); this.to.push(t); this.nodes.push(next);
      // Farthest-point choice on the finite forward distances.
      let best = -1;
      for (let v = 0; v < g.n; v++) {
        const d = Math.min(f[v]!, t[v]!);
        if (d < score[v]!) score[v] = d;
        if (Number.isFinite(score[v]!) && (best < 0 || score[v]! > score[best]!)) best = v;
      }
      if (best < 0 || score[best] === 0) break;
      next = best;
    }
  }

  /** Lower bound on the distance from v to the nearest target. */
  bound(v: number, targets: readonly number[]): number {
    let out = Infinity;
    for (const t of targets) {
      let b = 0;
      for (let i = 0; i < this.nodes.length; i++) {
        const a = this.to[i]![v]! - this.to[i]![t]!, c = this.from[i]![t]! - this.from[i]![v]!;
        if (a > b && a < Infinity) b = a;
        if (c > b && c < Infinity) b = c;
      }
      if (b < out) out = b;
    }
    return out === Infinity ? 0 : out * (1 - 1e-12);
  }

  query(s: Sources, t: readonly number[], trace = false): PathResult {
    const memo = new Float64Array(this.g.n).fill(-1);
    return search(this.g, s, t, v => (memo[v]! >= 0 ? memo[v]! : (memo[v] = this.bound(v, t))), trace);
  }
}
