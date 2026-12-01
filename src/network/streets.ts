import { Rng, fbm } from '../core/rng.js';
import { components, RoadNetwork, SearchGraph, type Edge, type Turn } from './graph.js';

export interface City { net: RoadNetwork; width: number; height: number; /** River centre line, metres. */ river: [number, number][] }

const SPEED = [8, 12, 17, 25];
const NAMES = ['Alder', 'Basin', 'Cooper', 'Dorset', 'Ember', 'Fuller', 'Granary', 'Hollow', 'Iron', 'Juniper', 'Kiln', 'Linden', 'Mason',
  'Needle', 'Orchard', 'Pewter', 'Quarry', 'Rope', 'Saddle', 'Tanner', 'Upland', 'Vesper', 'Weaver', 'Yarrow'];

/**
 * A city on a warped grid: arterials every sixth line, missing blocks, one-way locals, a diagonal boulevard and
 * a river that only arterials cross. The result is the largest strongly connected part, with turn rules.
 */
export function generateCity(seed: number, cols: number, rows: number, spacing = 110): City {
  const r = new Rng(seed), W = (cols - 1) * spacing, H = (rows - 1) * spacing;
  const px: number[] = [], py: number[] = [];
  for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
    const u = i / 9, v = j / 9;
    px.push(i * spacing + spacing * (1.5 * fbm(u, v, seed + 1, 3) + r.range(-0.12, 0.12)));
    py.push(j * spacing + spacing * (1.5 * fbm(u, v, seed + 2, 3) + r.range(-0.12, 0.12)));
  }
  const river: [number, number][] = [];
  for (let k = -2; k <= 42; k++) river.push([(W * k) / 40, H * (0.52 + 0.16 * Math.sin(k / 6 + seed) + 0.08 * fbm(k / 5, 3, seed + 5, 3))]);
  const crosses = (a: number, b: number): boolean => river.some((p, k) => {
    const q = river[k + 1];
    if (!q) return false;
    const o = (ux: number, uy: number, vx: number, vy: number, wx: number, wy: number): number => (vx - ux) * (wy - uy) - (vy - uy) * (wx - ux);
    return o(...p, ...q, px[a]!, py[a]!) * o(...p, ...q, px[b]!, py[b]!) < 0 &&
      o(px[a]!, py[a]!, px[b]!, py[b]!, ...p) * o(px[a]!, py[a]!, px[b]!, py[b]!, ...q) < 0;
  });
  const edges: Edge[] = [];
  const add = (a: number, b: number, kind: number, name: string, oneWay: number): void => {
    if (crosses(a, b) && kind < 2) return;
    const length = Math.hypot(px[a]! - px[b]!, py[a]! - py[b]!) * (1 + 0.04 * r.next()), time = length / SPEED[kind]!;
    const e = { length, time, kind, name, ...(kind >= 2 ? { profile: 0 } : kind === 1 ? { profile: 1 } : {}) };
    if (oneWay >= 0) edges.push({ from: a, to: b, ...e });
    if (oneWay <= 0) edges.push({ from: b, to: a, ...e });
  };
  const kindOf = (k: number): number => (k % 12 === 6 ? 3 : k % 6 === 3 ? 2 : k % 3 === 0 ? 1 : 0);
  for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
    const v = j * cols + i, kh = kindOf(j), kv = kindOf(i);
    const way = (k: number, line: number): number => (k === 0 && line % 4 === 1 ? (line % 8 === 1 ? 1 : -1) : 0);
    if (i + 1 < cols && (kh > 0 || !r.bool(0.13))) add(v, v + 1, kh, `${NAMES[j % NAMES.length]!} Street`, way(kh, j));
    if (j + 1 < rows && (kv > 0 || !r.bool(0.13))) add(v, v + cols, kv, `${NAMES[(i * 7 + 3) % NAMES.length]!} Avenue`, way(kv, i));
    if (i === j && i + 1 < cols && j + 1 < rows) add(v, v + cols + 1, 2, 'Long Boulevard', 0);
  }
  // Keep the largest strongly connected part of the node graph, renumbered.
  const comp = components(new SearchGraph(px.length, edges.map(e => [e.from, e.to, e.time])));
  const size = new Map<number, number>();
  for (const c of comp) size.set(c, (size.get(c) ?? 0) + 1);
  const main = [...size].reduce((a, b) => (b[1] > a[1] ? b : a))[0];
  const id = new Map<number, number>(), x: number[] = [], y: number[] = [];
  for (let v = 0; v < px.length; v++) if (comp[v] === main) { id.set(v, x.length); x.push(px[v]!); y.push(py[v]!); }
  const kept = edges.filter(e => id.has(e.from) && id.has(e.to)).map(e => ({ ...e, from: id.get(e.from)!, to: id.get(e.to)! }));
  const turns: Turn[] = [];
  const out: number[][] = x.map(() => []);
  kept.forEach((e, i) => out[e.from]!.push(i));
  kept.forEach((e, i) => {
    for (const j of out[e.to]!) {
      const f = kept[j]!;
      if (f.to === e.from) {
        // No U-turns except at dead ends.
        turns.push({ from: i, to: j, cost: out[e.to]!.length > 1 ? Infinity : 12 });
        continue;
      }
      const ax = x[e.to]! - x[e.from]!, ay = y[e.to]! - y[e.from]!, bx = x[f.to]! - x[f.from]!, by = y[f.to]! - y[f.from]!;
      const ang = Math.atan2(ax * by - ay * bx, ax * bx + ay * by);
      // y points north: positive angles are left turns, which wait longer and are sometimes banned.
      if (ang > 0.7) turns.push({ from: i, to: j, cost: e.kind >= 2 && f.kind >= 1 && r.bool(0.18) ? Infinity : 7 });
      else if (ang < -0.7) turns.push({ from: i, to: j, cost: 3 });
    }
  });
  return { net: new RoadNetwork(x, y, kept, turns), width: W, height: H, river };
}
