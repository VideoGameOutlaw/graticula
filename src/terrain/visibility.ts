import { sample, type Dem } from './grid.js';

export interface SightOptions {
  /** Heights above ground at either end, metres. */
  observer?: number; target?: number;
  /** Sphere radius and refraction coefficient; the drop over distance s is s^2 (1 - k) / 2R. */
  radius?: number; refraction?: number;
}

const drop = (s: number, o: SightOptions): number =>
  o.radius === Infinity ? 0 : (s * s * (1 - (o.refraction ?? 0.13))) / (2 * (o.radius ?? 6371008.77));

/**
 * Line of sight over the bilinear surface, with curvature and refraction. The ray is tested wherever it
 * crosses a lattice line and at the middle of each cell it traverses.
 */
export function lineOfSight(d: Dem, x0: number, y0: number, x1: number, y1: number, o: SightOptions = {}): {
  visible: boolean; /** Largest obstruction angle (tangent) and the angle to the target. */ horizon: number; angle: number; blockedAt: [number, number] | null;
} {
  const eye = sample(d, x0, y0) + (o.observer ?? 1.7), L = Math.hypot(x1 - x0, y1 - y0);
  if (L === 0) return { visible: true, horizon: -Infinity, angle: 0, blockedAt: null };
  const tan = (t: number, h: number): number => {
    const s = t * L * d.cell;
    return (sample(d, x0 + t * (x1 - x0), y0 + t * (y1 - y0)) + h - drop(s, o) - eye) / s;
  };
  const ts: number[] = [];
  const cross = (a: number, b: number): void => {
    if (a === b) return;
    const lo = Math.min(a, b), hi = Math.max(a, b);
    for (let k = Math.floor(lo) + 1; k < hi; k++) ts.push((k - a) / (b - a));
  };
  cross(x0, x1); cross(y0, y1);
  ts.sort((a, b) => a - b);
  const angle = tan(1, o.target ?? 0);
  let horizon = -Infinity, blockedAt: [number, number] | null = null, prev = 0;
  const check = (t: number): void => {
    if (t <= 1e-9 || t >= 1 - 1e-9) return;
    const a = tan(t, 0);
    if (a > horizon) {
      horizon = a;
      if (a > angle + 1e-12 && !blockedAt) blockedAt = [x0 + t * (x1 - x0), y0 + t * (y1 - y0)];
    }
  };
  for (const t of ts) { check((prev + t) / 2); check(t); prev = t; }
  check((prev + 1) / 2);
  return { visible: horizon <= angle + 1e-12, horizon, angle, blockedAt };
}

/** Cells whose surface (plus target height) can be seen, by an exact sight line to every cell within `maxCells`. */
export function viewshed(d: Dem, x: number, y: number, o: SightOptions = {}, maxCells = Infinity): Uint8Array {
  const r = viewshedRows(d, x, y, o, maxCells);
  for (;;) { const s = r.next(); if (s.done) return s.value; }
}

/** The same, a row at a time; yields the share done. */
export function* viewshedRows(d: Dem, x: number, y: number, o: SightOptions = {}, maxCells = Infinity): Generator<number, Uint8Array, undefined> {
  const out = new Uint8Array(d.w * d.h);
  for (let j = 0; j < d.h; j++) {
    for (let i = 0; i < d.w; i++) if (Math.hypot(i - x, j - y) <= maxCells && seen(d, x, y, i, j, o)) out[j * d.w + i] = 1;
    yield (j + 1) / d.h;
  }
  return out;
}

/** The verdict of `lineOfSight` alone: walks the lattice crossings outwards and stops at the first obstruction. */
function seen(d: Dem, x0: number, y0: number, x1: number, y1: number, o: SightOptions): boolean {
  const eye = sample(d, x0, y0) + (o.observer ?? 1.7), dx = x1 - x0, dy = y1 - y0, L = Math.hypot(dx, dy);
  if (L === 0) return true;
  const at = (t: number, h: number): number => { const s = t * L * d.cell; return (sample(d, x0 + t * dx, y0 + t * dy) + h - drop(s, o) - eye) / s; };
  const limit = at(1, o.target ?? 0) + 1e-12;
  const clear = (t: number): boolean => t <= 1e-9 || t >= 1 - 1e-9 || at(t, 0) <= limit;
  // Crossings with x lines and with y lines, each in order along the ray.
  const loX = Math.min(x0, x1), loY = Math.min(y0, y1);
  const nx = dx === 0 ? 0 : Math.max(0, Math.ceil(Math.max(x0, x1)) - 1 - Math.floor(loX)), ny = dy === 0 ? 0 : Math.max(0, Math.ceil(Math.max(y0, y1)) - 1 - Math.floor(loY));
  const tx = (k: number): number => (dx > 0 ? Math.floor(loX) + 1 + k - x0 : Math.floor(loX) + nx - k - x0) / dx;
  const ty = (k: number): number => (dy > 0 ? Math.floor(loY) + 1 + k - y0 : Math.floor(loY) + ny - k - y0) / dy;
  let i = 0, j = 0, prev = 0;
  while (i < nx || j < ny) {
    const a = i < nx ? tx(i) : Infinity, b = j < ny ? ty(j) : Infinity, t = Math.min(a, b);
    if (a <= b) i++; else j++;
    if (!clear((prev + t) / 2) || !clear(t)) return false;
    prev = t;
  }
  return clear((prev + 1) / 2);
}
