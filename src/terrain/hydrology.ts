import { MinHeap } from '../core/heap.js';
import type { Dem } from './grid.js';

export const DX = [1, 1, 0, -1, -1, -1, 0, 1] as const;
export const DY = [0, 1, 1, 1, 0, -1, -1, -1] as const;

export interface Drainage {
  /** Elevations with every pit filled to its spill level. */
  readonly filled: Float64Array;
  /** Direction code 0-7 of each cell's outflow, or -1 for a cell draining off the sheet. */
  readonly dir: Int8Array;
  /** Number of cells draining through each cell, itself included. */
  readonly acc: Float64Array;
  /** Cells ordered from outlets upstream. */
  readonly order: Int32Array;
}

/**
 * Priority-flood from the border (Barnes et al. 2014). A cell is reached first along its lowest escape route,
 * which fixes both the fill level and a drainage direction through flats, so the result is a forest.
 * Where the terrain itself slopes down, the steepest descent among finished neighbours is used instead.
 */
export function drainage(d: Dem): Drainage {
  const { w, h, z } = d, n = w * h;
  const filled = new Float64Array(n), dir = new Int8Array(n).fill(-1), order = new Int32Array(n);
  const seen = new Uint8Array(n), rank = new Int32Array(n);
  const heap = new MinHeap();
  // Ties between equal fill levels are broken by arrival, so flats drain along shortest paths.
  const queue: number[] = [];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (x > 0 && y > 0 && x < w - 1 && y < h - 1) continue;
    const i = y * w + x;
    seen[i] = 1; filled[i] = z[i]!;
    heap.push(z[i]!, i);
  }
  let k = 0, q = 0, level = -Infinity;
  while (heap.size || q < queue.length) {
    let i: number;
    if (q < queue.length && (heap.size === 0 || heap.minKey >= level)) i = queue[q++]!;
    else { i = heap.pop(); if (filled[i]! > level) { level = filled[i]!; queue.length = 0; q = 0; } }
    rank[i] = k; order[k++] = i;
    const x = i % w, y = (i - x) / w;
    // Steepest finished neighbour that is strictly lower on the filled surface.
    let best = 0;
    for (let e = 0; e < 8; e++) {
      const nx = x + DX[e]!, ny = y + DY[e]!;
      if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
      const j = ny * w + nx;
      if (seen[j] && (j === i || rank[j]! < k - 1) && order[rank[j]!] === j && filled[j]! < filled[i]!) {
        const s = (filled[i]! - filled[j]!) / (e % 2 ? Math.SQRT2 : 1);
        if (s > best) { best = s; dir[i] = e; }
      }
      if (seen[j]) continue;
      seen[j] = 1;
      dir[j] = (e + 4) % 8;
      if (z[j]! <= filled[i]!) { filled[j] = filled[i]!; queue.push(j); level = filled[i]!; }
      else { filled[j] = z[j]!; heap.push(z[j]!, j); }
    }
    // Border cells with no lower neighbour drain off the sheet.
    if (best === 0 && (x === 0 || y === 0 || x === w - 1 || y === h - 1)) dir[i] = -1;
  }
  const acc = new Float64Array(n).fill(1);
  for (let t = n - 1; t >= 0; t--) {
    const i = order[t]!, e = dir[i]!;
    if (e >= 0) acc[i + DY[e]! * w + DX[e]!]! += acc[i]!;
  }
  return { filled, dir, acc, order };
}

/** All cells that drain through the given one. */
export function watershed(d: Dem, f: Drainage, x: number, y: number): Uint8Array {
  const mask = new Uint8Array(d.w * d.h), start = y * d.w + x, st = [start];
  mask[start] = 1;
  while (st.length) {
    const i = st.pop()!, cx = i % d.w, cy = (i - cx) / d.w;
    for (let e = 0; e < 8; e++) {
      const nx = cx + DX[e]!, ny = cy + DY[e]!;
      if (nx < 0 || ny < 0 || nx >= d.w || ny >= d.h) continue;
      const j = ny * d.w + nx;
      if (!mask[j] && f.dir[j] === (e + 4) % 8) { mask[j] = 1; st.push(j); }
    }
  }
  return mask;
}

/** Downstream path from a cell to the edge of the sheet. */
export function flowPath(d: Dem, f: Drainage, x: number, y: number): [number, number][] {
  const out: [number, number][] = [[x, y]];
  for (let e = f.dir[y * d.w + x]!; e >= 0; e = f.dir[y * d.w + x]!) {
    x += DX[e]!; y += DY[e]!;
    out.push([x, y]);
  }
  return out;
}

/** Stream polylines where the accumulation passes a threshold, each ending at a junction or outlet. */
export function streams(d: Dem, f: Drainage, threshold: number): { points: [number, number][]; acc: number }[] {
  const { w } = d, n = d.w * d.h, isStream = (i: number): boolean => f.acc[i]! >= threshold;
  const inflow = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const e = f.dir[i]!;
    if (isStream(i) && e >= 0) inflow[i + DY[e]! * w + DX[e]!]!++;
  }
  const out: { points: [number, number][]; acc: number }[] = [];
  for (let s = 0; s < n; s++) {
    if (!isStream(s) || inflow[s] === 1) continue;
    const points: [number, number][] = [[s % w, Math.floor(s / w)]];
    let i = s, acc = f.acc[s]!;
    while (f.dir[i]! >= 0) {
      i += DY[f.dir[i]!]! * w + DX[f.dir[i]!]!;
      points.push([i % w, Math.floor(i / w)]);
      if (inflow[i] !== 1) break;
      acc = f.acc[i]!;
    }
    if (points.length > 1) out.push({ points, acc });
  }
  return out;
}
