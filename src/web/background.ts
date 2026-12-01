import { generateCity } from '../network/streets.js';
import { isochrone } from '../network/isochrone.js';
import type { RoadNetwork } from '../network/graph.js';
import type { MultiPolygon } from '../geom/types.js';
import { generatePlanet, type Planet } from '../synth/planet.js';
import { contours, levelRange, type Contour } from '../terrain/contours.js';
import type { Dem } from '../terrain/grid.js';
import { drainage, streams, type Drainage } from '../terrain/hydrology.js';
import { syntheticDem } from '../terrain/synthetic.js';

/** Work of a second or more, described by plain values so that it can be sent to a worker. */
export interface Jobs {
  planet: { in: { seed: number; level: number }; out: Planet };
  reach: { in: { city: [number, number, number]; node: number; seconds: number; metres: number }; out: MultiPolygon };
  terrain: { in: { seed: number; size: number; cell: number; drops: number }; out: { dem: Dem; flow: Drainage; lines: Contour[]; rivers: { points: [number, number][]; acc: number }[] } };
}
export type Kind = keyof Jobs;

let net: { key: string; net: RoadNetwork } | null = null;
const run: { [K in Kind]: (a: Jobs[K]['in']) => Jobs[K]['out'] } = {
  planet: a => generatePlanet(a.seed, a.level),
  reach(a) {
    const key = a.city.join();
    if (net?.key !== key) net = { key, net: generateCity(...a.city).net };
    return isochrone(net.net, a.node, a.seconds, a.metres);
  },
  terrain(a) {
    const dem = syntheticDem(a.seed, a.size, a.cell, a.drops), flow = drainage(dem);
    return { dem, flow, lines: contours(dem, levelRange(dem, 40)), rivers: streams(dem, flow, 120) };
  },
};
export function perform<K extends Kind>(kind: K, a: Jobs[K]['in']): Jobs[K]['out'] { return run[kind](a); }

export interface Call { id: number; kind: Kind; args: Jobs[Kind]['in'] }
export interface Reply { id: number; value?: unknown; error?: string }

let worker: Worker | null | undefined, next = 0;
const waiting = new Map<number, { call: Call; done: (v: unknown) => void; failed: (e: Error) => void }>();
function here(w: { call: Call; done: (v: unknown) => void; failed: (e: Error) => void }): void {
  // Let the page paint before the work starts.
  setTimeout(() => { try { w.done(perform(w.call.kind, w.call.args as never)); } catch (e) { w.failed(e as Error); } }, 30);
}
function start(): Worker | null {
  if (typeof Worker === 'undefined') return null;
  try {
    const w = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
    w.onmessage = (e: MessageEvent<Reply>) => {
      const q = waiting.get(e.data.id);
      waiting.delete(e.data.id);
      if (e.data.error !== undefined) q?.failed(new Error(e.data.error)); else q?.done(e.data.value);
    };
    // A browser without module workers: do everything on the page instead.
    w.onerror = () => { worker = null; w.terminate(); for (const q of waiting.values()) here(q); waiting.clear(); };
    return w;
  } catch { return null; }
}

/** Runs a job in a worker, or on the page where there are no workers. */
export function inBackground<K extends Kind>(kind: K, args: Jobs[K]['in']): Promise<Jobs[K]['out']> {
  if (worker === undefined) worker = start();
  return new Promise((done, failed) => {
    const w = { call: { id: next++, kind, args } as Call, done: done as (v: unknown) => void, failed };
    if (!worker) { here(w); return; }
    waiting.set(w.call.id, w);
    worker.postMessage(w.call);
  });
}
