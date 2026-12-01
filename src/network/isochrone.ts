import { bufferLines } from '../geom/algorithms.js';
import type { MultiPolygon, Pt } from '../geom/types.js';
import type { RoadNetwork } from './graph.js';
import { distances } from './search.js';

/** Street pieces reachable within the time limit; the last piece of each street is cut where time runs out. */
export function reachable(net: RoadNetwork, node: number, seconds: number): { lines: Pt[][]; edges: number } {
  const { dist, order } = distances(net.states, net.sources(node), Infinity), lines: Pt[][] = [];
  let edges = 0;
  for (const s of order) {
    const e = net.edges[s]!, start = dist[s]! - e.time;
    if (start > seconds) continue;
    edges++;
    const t = e.time === 0 ? 1 : Math.min(1, (seconds - start) / e.time), ax = net.x[e.from]!, ay = net.y[e.from]!;
    lines.push([[ax, ay], [ax + t * (net.x[e.to]! - ax), ay + t * (net.y[e.to]! - ay)]]);
  }
  return { lines, edges };
}

/** Isochrone polygon: the reachable streets buffered by `reach` metres. */
export function isochrone(net: RoadNetwork, node: number, seconds: number, reach = 60): MultiPolygon {
  const { lines } = reachable(net, node, seconds);
  // Opposite directions of one street give the same capsule; keep the longer.
  const best = new Map<string, Pt[]>();
  for (const l of lines) {
    const k = l.map(p => `${Math.round(p[0])},${Math.round(p[1])}`).sort().join('|');
    if (!best.has(k)) best.set(k, l);
  }
  return best.size ? bufferLines([...best.values()], reach, 12) : [];
}
