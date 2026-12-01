import { Rng } from '../core/rng.js';

export type Matrix = readonly (readonly number[])[];

export function tourLength(d: Matrix, tour: readonly number[]): number {
  let s = 0;
  for (let i = 0; i < tour.length; i++) s += d[tour[i]!]![tour[(i + 1) % tour.length]!]!;
  return s;
}

function nearestNeighbour(d: Matrix, start: number): number[] {
  const n = d.length, left = new Set(Array.from({ length: n }, (_, i) => i)), t = [start];
  left.delete(start);
  while (left.size) {
    const u = t[t.length - 1]!;
    let b = -1;
    for (const v of left) if (b < 0 || d[u]![v]! < d[u]![b]!) b = v;
    t.push(b); left.delete(b);
  }
  return t;
}

/** 2-opt and Or-opt to a local optimum. The matrix must be symmetric. */
export function improveTour(d: Matrix, tour: readonly number[]): number[] {
  const t = [...tour], n = t.length;
  if (n < 4) return t;
  for (let better = true; better;) {
    better = false;
    for (let i = 0; i < n - 1; i++) for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      const a = t[i]!, b = t[i + 1]!, c = t[j]!, e = t[(j + 1) % n]!;
      if (d[a]![c]! + d[b]![e]! < d[a]![b]! + d[c]![e]! - 1e-9) {
        for (let p = i + 1, q = j; p < q; p++, q--) { const x = t[p]!; t[p] = t[q]!; t[q] = x; }
        better = true;
      }
    }
    for (let len = 1; len <= 3 && !better; len++) for (let i = 0; i < n && !better; i++) {
      const at = (k: number): number => t[((k % n) + n) % n]!;
      const p = at(i - 1), s = at(i), e = at(i + len - 1), q = at(i + len);
      const gain = d[p]![s]! + d[e]![q]! - d[p]![q]!;
      for (let k = i + len; k < i + n - 1; k++) {
        const u = at(k), v = at(k + 1), base = d[u]![v]!;
        const fwd = d[u]![s]! + d[e]![v]! - base, rev = d[u]![e]! + d[s]![v]! - base;
        if (Math.min(fwd, rev) < gain - 1e-9) {
          const seg = Array.from({ length: len }, (_, m) => at(i + m)), rest = Array.from({ length: n - len }, (_, m) => at(i + len + m));
          const pos = rest.indexOf(u) + 1;
          rest.splice(pos, 0, ...(fwd <= rev ? seg : seg.reverse()));
          t.splice(0, n, ...rest);
          better = true;
          break;
        }
      }
    }
  }
  return t;
}

/** Iterated local search: nearest neighbour, 2-opt, Or-opt, and double-bridge kicks. */
export function solveTsp(d: Matrix, kicks = 60, seed = 1): number[] {
  const n = d.length;
  if (n <= 3) return Array.from({ length: n }, (_, i) => i);
  const r = new Rng(seed);
  let best = improveTour(d, nearestNeighbour(d, 0)), len = tourLength(d, best);
  for (let k = 0; k < kicks && n >= 8; k++) {
    const c = [r.int(1, n - 1), r.int(1, n - 1), r.int(1, n - 1)].sort((a, b) => a - b) as [number, number, number];
    const t = improveTour(d, [...best.slice(0, c[0]), ...best.slice(c[1], c[2]), ...best.slice(c[0], c[1]), ...best.slice(c[2])]);
    const l = tourLength(d, t);
    if (l < len - 1e-9) { best = t; len = l; }
  }
  return best;
}

/** Held-Karp 1-tree bound by subgradient ascent: no tour can be shorter. */
export function tourLowerBound(d: Matrix, upper: number, iterations = 400): number {
  const n = d.length;
  if (n < 3) return n === 2 ? 2 * d[0]![1]! : 0;
  const pi = new Float64Array(n), deg = new Int32Array(n), key = new Float64Array(n), par = new Int32Array(n), used = new Uint8Array(n);
  let best = -Infinity, lambda = 2, since = 0;
  for (let it = 0; it < iterations; it++) {
    // Minimum spanning tree of nodes 1..n-1 under modified costs, plus the two cheapest edges at node 0.
    deg.fill(0); key.fill(Infinity); used.fill(0);
    key[1] = 0; par[1] = -1;
    let cost = 0;
    for (let k = 1; k < n; k++) {
      let u = -1;
      for (let v = 1; v < n; v++) if (!used[v] && (u < 0 || key[v]! < key[u]!)) u = v;
      used[u] = 1; cost += key[u]!;
      if (par[u]! >= 0) { deg[u]!++; deg[par[u]!]!++; }
      for (let v = 1; v < n; v++) {
        const c = d[u]![v]! + pi[u]! + pi[v]!;
        if (!used[v] && c < key[v]!) { key[v] = c; par[v] = u; }
      }
    }
    let a = -1, b = -1;
    for (let v = 1; v < n; v++) {
      const c = d[0]![v]! + pi[v]!;
      if (a < 0 || c < d[0]![a]! + pi[a]!) { b = a; a = v; } else if (b < 0 || c < d[0]![b]! + pi[b]!) b = v;
    }
    cost += d[0]![a]! + pi[a]! + d[0]![b]! + pi[b]! + 2 * pi[0]!;
    deg[0]! += 2; deg[a]!++; deg[b]!++;
    let sum = 0, norm = 0;
    for (let v = 0; v < n; v++) { sum += pi[v]!; norm += (deg[v]! - 2) ** 2; }
    const bound = cost - 2 * sum;
    if (bound > best + 1e-9) { best = bound; since = 0; } else if (++since > 12) { lambda /= 2; since = 0; }
    if (norm === 0) break;
    const step = (lambda * Math.max(upper - bound, upper * 1e-4)) / norm;
    for (let v = 1; v < n; v++) pi[v]! += step * (deg[v]! - 2);
  }
  return best;
}

export interface VehiclePlan { routes: number[][]; cost: number; lowerBound: number }

/** Capacitated vehicle routing from depot 0: Clarke-Wright savings, then relocation and tour improvement. */
export function solveVrp(d: Matrix, demand: readonly number[], capacity: number): VehiclePlan {
  const n = d.length;
  if (demand.some(q => q > capacity || q < 0)) throw new RangeError('a demand does not fit in a vehicle');
  let routes: number[][] = Array.from({ length: n - 1 }, (_, i) => [i + 1]);
  const load = (r: readonly number[]): number => r.reduce((s, v) => s + demand[v]!, 0);
  const cost = (r: readonly number[]): number => tourLength(d, [0, ...r]);
  const save: [number, number, number][] = [];
  for (let i = 1; i < n; i++) for (let j = i + 1; j < n; j++) save.push([d[0]![i]! + d[0]![j]! - d[i]![j]!, i, j]);
  save.sort((a, b) => b[0] - a[0]);
  const of = (v: number): number => routes.findIndex(r => r.includes(v));
  for (const [s, i, j] of save) {
    if (s <= 0) break;
    const a = of(i), b = of(j);
    if (a === b) continue;
    let A = routes[a]!, B = routes[b]!;
    if (load(A) + load(B) > capacity) continue;
    if (A[0] === i) A = [...A].reverse();
    if (B[B.length - 1] === j) B = [...B].reverse();
    if (A[A.length - 1] !== i || B[0] !== j) continue;
    routes = [...routes.filter((_, k) => k !== a && k !== b), [...A, ...B]];
  }
  const tidy = (r: number[]): number[] => {
    const t = improveTour(d, [0, ...r]), k = t.indexOf(0), o = [...t.slice(k + 1), ...t.slice(0, k)];
    return cost(o) < cost(r) - 1e-9 ? o : r;
  };
  routes = routes.map(tidy);
  for (let better = true; better;) {
    better = false;
    search: for (let a = 0; a < routes.length; a++) for (let i = 0; i < routes[a]!.length; i++) {
      const v = routes[a]![i]!, without = routes[a]!.filter(x => x !== v), gain = cost(routes[a]!) - cost(without);
      for (let b = 0; b < routes.length; b++) {
        if (a === b || load(routes[b]!) + demand[v]! > capacity) continue;
        for (let k = 0; k <= routes[b]!.length; k++) {
          const w = [...routes[b]!.slice(0, k), v, ...routes[b]!.slice(k)];
          if (cost(w) - cost(routes[b]!) < gain - 1e-9) {
            routes[a] = without; routes[b] = w;
            routes = routes.filter(r => r.length).map(tidy);
            better = true;
            break search;
          }
        }
      }
    }
  }
  // Two bounds: the radial one (each unit of load travels out and back), and the tour over all stops.
  let radial = 0;
  for (let v = 1; v < n; v++) radial += (2 * d[0]![v]! * demand[v]!) / capacity;
  const total = routes.reduce((s, r) => s + cost(r), 0);
  return { routes, cost: total, lowerBound: Math.max(radial, tourLowerBound(d, total)) };
}
