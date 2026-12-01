/** Directed graph in compressed rows. Positions are planar metres, used only by goal-directed searches. */
export class SearchGraph {
  readonly first: Int32Array;
  readonly head: Int32Array;
  readonly weight: Float64Array;
  /** Original index of each stored arc. */
  readonly arc: Int32Array;

  constructor(readonly n: number, arcs: readonly (readonly [from: number, to: number, w: number])[],
    readonly x: ArrayLike<number> = new Float64Array(n), readonly y: ArrayLike<number> = new Float64Array(n)) {
    this.first = new Int32Array(n + 1);
    for (const [f, t, w] of arcs) {
      if (!(f >= 0 && f < n && t >= 0 && t < n)) throw new RangeError('arc endpoint out of range');
      if (!(w >= 0)) throw new RangeError('arc weights must be non-negative');
      this.first[f + 1]!++;
    }
    for (let i = 0; i < n; i++) this.first[i + 1]! += this.first[i]!;
    const at = this.first.slice();
    this.head = new Int32Array(arcs.length);
    this.weight = new Float64Array(arcs.length);
    this.arc = new Int32Array(arcs.length);
    arcs.forEach(([f, t, w], i) => {
      const k = at[f]!++;
      this.head[k] = t; this.weight[k] = w; this.arc[k] = i;
    });
  }

  get m(): number { return this.head.length; }

  reversed(): SearchGraph {
    const arcs: [number, number, number][] = [];
    for (let u = 0; u < this.n; u++) for (let k = this.first[u]!; k < this.first[u + 1]!; k++) arcs.push([this.head[k]!, u, this.weight[k]!]);
    return new SearchGraph(this.n, arcs, this.x, this.y);
  }
}

export interface Edge {
  from: number; to: number;
  /** Metres and free-flow seconds. */
  length: number; time: number;
  /** Street class: 0 local, 1 collector, 2 arterial, 3 motorway. */
  kind: number;
  /** Index of the profile in the network's table, for time-dependent travel. */
  profile?: number;
  name?: string;
}

export interface Turn { from: number; to: number; /** Seconds, or Infinity when forbidden. */ cost: number }

/** A street network with turn costs. Routes are found on the graph of edges, so turns are exact. */
export class RoadNetwork {
  /** One state per street edge; an arc from e to f costs f's time plus the turn. */
  readonly states: SearchGraph;
  readonly outEdges: number[][];
  readonly inEdges: number[][];

  constructor(readonly x: readonly number[], readonly y: readonly number[], readonly edges: readonly Edge[], readonly turns: readonly Turn[] = []) {
    const n = x.length;
    this.outEdges = Array.from({ length: n }, () => []);
    this.inEdges = Array.from({ length: n }, () => []);
    edges.forEach((e, i) => { this.outEdges[e.from]!.push(i); this.inEdges[e.to]!.push(i); });
    const cost = new Map<number, number>();
    for (const t of turns) cost.set(t.from * edges.length + t.to, t.cost);
    const arcs: [number, number, number][] = [];
    edges.forEach((e, i) => {
      for (const j of this.outEdges[e.to]!) {
        const c = cost.get(i * edges.length + j) ?? 0;
        if (c < Infinity) arcs.push([i, j, edges[j]!.time + c]);
      }
    });
    this.states = new SearchGraph(edges.length, arcs, edges.map(e => x[e.to]!), edges.map(e => y[e.to]!));
  }

  get n(): number { return this.x.length; }
  /** Start states for a trip from a node: its outgoing edges, already paid for. */
  sources(node: number): [number, number][] { return this.outEdges[node]!.map(e => [e, this.edges[e]!.time]); }
  targets(node: number): number[] { return this.inEdges[node]!; }

  /** Fastest speed on any edge relative to straight-line distance, for admissible heuristics. */
  maxSpeed(): number {
    let v = 0;
    for (const e of this.edges) {
      const d = Math.hypot(this.x[e.to]! - this.x[e.from]!, this.y[e.to]! - this.y[e.from]!);
      if (e.time > 0) v = Math.max(v, d / e.time);
    }
    return v;
  }
}

/** Strongly connected component of every node (Tarjan, iterative). */
export function components(g: SearchGraph): Int32Array {
  const comp = new Int32Array(g.n).fill(-1), low = new Int32Array(g.n), num = new Int32Array(g.n).fill(-1);
  const stack: number[] = [], on = new Uint8Array(g.n);
  let t = 0, c = 0;
  for (let s = 0; s < g.n; s++) {
    if (num[s] !== -1) continue;
    const call: [number, number][] = [[s, g.first[s]!]];
    num[s] = low[s] = t++; stack.push(s); on[s] = 1;
    while (call.length) {
      const f = call[call.length - 1]!, u = f[0];
      if (f[1] < g.first[u + 1]!) {
        const v = g.head[f[1]++]!;
        if (num[v] === -1) { num[v] = low[v] = t++; stack.push(v); on[v] = 1; call.push([v, g.first[v]!]); }
        else if (on[v]) low[u] = Math.min(low[u]!, num[v]!);
      } else {
        call.pop();
        if (call.length) { const p = call[call.length - 1]![0]; low[p] = Math.min(low[p]!, low[u]!); }
        if (low[u] === num[u]) {
          for (;;) { const v = stack.pop()!; on[v] = 0; comp[v] = c; if (v === u) break; }
          c++;
        }
      }
    }
  }
  return comp;
}
