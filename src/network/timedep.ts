import { MinHeap } from '../core/heap.js';
import type { RoadNetwork } from './graph.js';

/** Periodic piecewise-linear travel-time factor over a day. */
export class Profile {
  static readonly DAY = 86400;
  constructor(readonly t: readonly number[], readonly f: readonly number[]) {
    if (t.length !== f.length || t.length < 1 || t[0] !== 0) throw new RangeError('a profile starts at 0 and pairs times with factors');
    for (let i = 1; i < t.length; i++) if (!(t[i]! > t[i - 1]! && t[i]! < Profile.DAY)) throw new RangeError('profile times must increase within the day');
    if (f.some(v => !(v > 0))) throw new RangeError('profile factors must be positive');
  }

  at(time: number): number {
    const s = ((time % Profile.DAY) + Profile.DAY) % Profile.DAY, { t, f } = this;
    let lo = 0, hi = t.length - 1;
    while (lo < hi) { const m = (lo + hi + 1) >> 1; if (t[m]! <= s) lo = m; else hi = m - 1; }
    const t1 = lo + 1 < t.length ? t[lo + 1]! : Profile.DAY, f1 = f[(lo + 1) % f.length]!;
    return f[lo]! + ((f1 - f[lo]!) * (s - t[lo]!)) / (t1 - t[lo]!);
  }

  /** First-in-first-out holds for a base time when the travel time never falls faster than the clock runs. */
  isFifo(base: number): boolean {
    return this.t.every((t, i) => {
      const t1 = i + 1 < this.t.length ? this.t[i + 1]! : Profile.DAY;
      return (base * (this.f[(i + 1) % this.f.length]! - this.f[i]!)) / (t1 - t) >= -1;
    });
  }
}

export interface TimedResult { arrival: number; edges: number[]; settled: number }

/** Earliest arrival by time-dependent Dijkstra (A* when a speed bound is given) over street edges with turn costs. */
export function earliestArrival(net: RoadNetwork, profiles: readonly Profile[], from: number, to: number, depart: number,
  maxSpeed = 0): TimedResult {
  const g = net.states, time = (e: number, at: number): number => {
    const p = net.edges[e]!.profile;
    return net.edges[e]!.time * (p === undefined ? 1 : profiles[p]!.at(at));
  };
  for (const e of net.edges) if (e.profile !== undefined && !profiles[e.profile]!.isFifo(e.time)) throw new RangeError('profile violates first-in-first-out');
  let slack = 1;
  for (const p of profiles) for (const f of p.f) slack = Math.min(slack, f);
  const h = (e: number): number => maxSpeed > 0 ? (Math.hypot(g.x[e]! - net.x[to]!, g.y[e]! - net.y[to]!) / maxSpeed) * slack * (1 - 1e-12) : 0;
  const arr = new Float64Array(g.n).fill(Infinity), prev = new Int32Array(g.n).fill(-1), done = new Uint8Array(g.n), heap = new MinHeap();
  if (from === to) return { arrival: depart, edges: [], settled: 0 };
  for (const e of net.outEdges[from]!) { arr[e] = depart + time(e, depart); heap.push(arr[e]! + h(e), e); }
  let settled = 0;
  while (heap.size) {
    const u = heap.pop();
    if (done[u]) continue;
    done[u] = 1; settled++;
    if (net.edges[u]!.to === to) {
      const edges: number[] = [];
      for (let v = u; v >= 0; v = prev[v]!) edges.push(v);
      return { arrival: arr[u]!, edges: edges.reverse(), settled };
    }
    for (let k = g.first[u]!; k < g.first[u + 1]!; k++) {
      const v = g.head[k]!, start = arr[u]! + (g.weight[k]! - net.edges[v]!.time), a = start + time(v, start);
      if (a < arr[v]!) { arr[v] = a; prev[v] = u; heap.push(a + h(v), v); }
    }
  }
  return { arrival: Infinity, edges: [], settled };
}
