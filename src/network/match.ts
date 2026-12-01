import { RTree } from '../geom/rtree.js';
import type { Pt } from '../geom/types.js';
import { SearchGraph, type RoadNetwork } from './graph.js';
import { distances } from './search.js';

export interface MatchOptions { sigma?: number; beta?: number; radius?: number; candidates?: number }
export interface Matched { edge: number; t: number; point: Pt }
export interface MatchResult {
  /** One position per input point, or null where the track left the network. */
  points: (Matched | null)[];
  /** Street edges driven, in order, for each unbroken stretch. */
  routes: number[][];
}

interface Cand extends Matched { d: number }

/** Map matching with a hidden Markov model (Newson and Krumm 2009), decoded by Viterbi. */
export class MapMatcher {
  private readonly tree: RTree;
  private readonly lengths: SearchGraph;

  constructor(private readonly net: RoadNetwork) {
    this.tree = RTree.bulk(net.edges.map(e => ({
      x0: Math.min(net.x[e.from]!, net.x[e.to]!), x1: Math.max(net.x[e.from]!, net.x[e.to]!),
      y0: Math.min(net.y[e.from]!, net.y[e.to]!), y1: Math.max(net.y[e.from]!, net.y[e.to]!),
    })));
    const arcs: [number, number, number][] = [], g = net.states;
    for (let u = 0; u < g.n; u++) for (let k = g.first[u]!; k < g.first[u + 1]!; k++) arcs.push([u, g.head[k]!, net.edges[g.head[k]!]!.length]);
    this.lengths = new SearchGraph(g.n, arcs);
  }

  private near(p: Pt, radius: number, limit: number): Cand[] {
    const { net } = this, out: Cand[] = [];
    for (const i of this.tree.search({ x0: p[0] - radius, y0: p[1] - radius, x1: p[0] + radius, y1: p[1] + radius })) {
      const e = net.edges[i]!, ax = net.x[e.from]!, ay = net.y[e.from]!, dx = net.x[e.to]! - ax, dy = net.y[e.to]! - ay;
      const t = Math.max(0, Math.min(1, ((p[0] - ax) * dx + (p[1] - ay) * dy) / (dx * dx + dy * dy || 1)));
      const q: Pt = [ax + t * dx, ay + t * dy], d = Math.hypot(q[0] - p[0], q[1] - p[1]);
      if (d <= radius) out.push({ edge: i, t, point: q, d });
    }
    return out.sort((a, b) => a.d - b.d || a.edge - b.edge).slice(0, limit);
  }

  match(track: readonly Pt[], opt: MatchOptions = {}): MatchResult {
    const sigma = opt.sigma ?? 12, beta = opt.beta ?? 25, radius = opt.radius ?? 5 * sigma, limit = opt.candidates ?? 10;
    const points: (Matched | null)[] = track.map(() => null), routes: number[][] = [];
    let cands: Cand[] = [], score: number[] = [], layers: { i: number; c: Cand[]; back: { from: number; path: number[] }[] }[] = [];
    const flush = (): void => {
      if (!layers.length) return;
      let k = score.indexOf(Math.max(...score));
      const route: number[] = [], pieces: number[][] = [];
      for (let l = layers.length - 1; l >= 0; l--) {
        const L = layers[l]!, c = L.c[k]!;
        points[L.i] = { edge: c.edge, t: c.t, point: c.point };
        const b = L.back[k]!;
        pieces.push(l === 0 ? [c.edge] : b.path);
        k = b.from;
      }
      for (const p of pieces.reverse()) for (const e of p) if (route[route.length - 1] !== e) route.push(e);
      routes.push(route);
      layers = [];
    };
    track.forEach((p, i) => {
      const next = this.near(p, radius, limit);
      if (!next.length) return;
      const emit = next.map(c => -0.5 * (c.d / sigma) ** 2);
      if (!layers.length) {
        layers.push({ i, c: next, back: next.map(() => ({ from: -1, path: [] })) });
        cands = next; score = emit;
        return;
      }
      const prev = track[layers[layers.length - 1]!.i]!, gc = Math.hypot(p[0] - prev[0], p[1] - prev[1]), reach = gc * 3 + 8 * beta + 2 * radius;
      const best = next.map(() => -Infinity), back = next.map(() => ({ from: -1, path: [] as number[] }));
      cands.forEach((a, k) => {
        if (score[k] === -Infinity) return;
        const { dist, prev: pr } = distances(this.lengths, [[a.edge, 0]], reach + this.net.edges[a.edge]!.length);
        next.forEach((b, j) => {
          const la = this.net.edges[a.edge]!.length, lb = this.net.edges[b.edge]!.length;
          let d: number, loop = false;
          if (a.edge === b.edge && b.t >= a.t) d = (b.t - a.t) * la;
          else if (a.edge === b.edge) {
            // Standing still with noise looks like a small step back; a true return needs a loop.
            d = (a.t - b.t) * la;
            if (d > 2 * sigma) return;
            loop = true;
          } else d = (1 - a.t) * la + dist[b.edge]! - (1 - b.t) * lb;
          const s = score[k]! + emit[j]! - Math.abs(d - gc) / beta - (loop ? 1 : 0);
          if (d < Infinity && s > best[j]!) {
            best[j] = s;
            const path: number[] = [];
            if (a.edge === b.edge) path.push(b.edge);
            else for (let v = b.edge; v >= 0; v = pr[v]!) path.push(v);
            back[j] = { from: k, path: path.reverse() };
          }
        });
      });
      if (best.every(s => s === -Infinity)) {
        flush();
        layers.push({ i, c: next, back: next.map(() => ({ from: -1, path: [] })) });
        cands = next; score = emit;
        return;
      }
      layers.push({ i, c: next, back });
      cands = next;
      score = best;
    });
    flush();
    return { points, routes };
  }
}
