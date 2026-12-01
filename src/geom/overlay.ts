import { GRID_LIMIT, snapRound } from './noding.js';
import type { MultiPolygon, Pt, Ring } from './types.js';
import { boxOf, openRing } from './types.js';

export type Op = 'union' | 'intersection' | 'difference' | 'xor';
export type FillRule = 'evenodd' | 'nonzero' | 'positive';

/** Decides from the winding numbers of both operands whether a face belongs to the result. */
export type FacePredicate = (wa: number, wb: number) => boolean;

interface Half { from: number; to: number; twin: number; next: number; dwa: number; dwb: number; wa: number; wb: number }

export interface ArrangementStats { segments: number; vertices: number; edges: number }
export interface GridOverlay { polygons: MultiPolygon; stats: ArrangementStats }

const inside: Record<FillRule, (w: number) => boolean> = {
  evenodd: w => (w & 1) !== 0, nonzero: w => w !== 0, positive: w => w > 0,
};

export function opPredicate(op: Op, rule: FillRule): FacePredicate {
  const f = inside[rule];
  switch (op) {
    case 'union': return (a, b) => f(a) || f(b);
    case 'intersection': return (a, b) => f(a) && f(b);
    case 'difference': return (a, b) => f(a) && !f(b);
    case 'xor': return (a, b) => f(a) !== f(b);
  }
}

/**
 * Overlay of integer rings. The snap-rounded arrangement is built as half-edges, each face gets its
 * winding numbers, and the boundary between wanted and unwanted faces is traced into polygons.
 */
export function overlayGrid(a: readonly Ring[], b: readonly Ring[], keep: FacePredicate): GridOverlay {
  const xy: number[] = [], owner: number[] = [];
  const add = (rings: readonly Ring[], who: number): void => {
    for (const r of rings) {
      const n = r.length;
      for (let i = 0; i < n; i++) {
        const p = r[i]!, q = r[(i + 1) % n]!;
        if (p[0] === q[0] && p[1] === q[1]) continue;
        xy.push(p[0], p[1], q[0], q[1]); owner.push(who);
      }
    }
  };
  add(a, 0); add(b, 1);
  const noded = snapRound({ xy, count: owner.length });
  const { vx, vy } = noded;
  const V = vx.length;

  // Merge coincident edges, accumulating how much each operand's winding changes across them.
  const edges = new Map<number, { u: number; v: number; a: number; b: number }>();
  noded.chains.forEach((ch, s) => {
    for (let i = 0; i + 1 < ch.length; i++) {
      const p = ch[i]!, q = ch[i + 1]!;
      const u = Math.min(p, q), v = Math.max(p, q), k = u * V + v, d = p < q ? 1 : -1;
      let e = edges.get(k);
      if (!e) { e = { u, v, a: 0, b: 0 }; edges.set(k, e); }
      if (owner[s] === 0) e.a += d; else e.b += d;
    }
  });
  const hs: Half[] = [];
  const out: number[][] = new Array<number[]>(V);
  for (const e of edges.values()) {
    if (e.a === 0 && e.b === 0) continue;
    const h = hs.length;
    // Crossing u->v from right to left raises the winding number by the edge's net multiplicity.
    hs.push({ from: e.u, to: e.v, twin: h + 1, next: -1, dwa: e.a, dwb: e.b, wa: NaN, wb: NaN });
    hs.push({ from: e.v, to: e.u, twin: h, next: -1, dwa: -e.a, dwb: -e.b, wa: NaN, wb: NaN });
    (out[e.u] ??= []).push(h); (out[e.v] ??= []).push(h + 1);
  }
  // Sort outgoing half-edges counter-clockwise; the face to the left of h continues with the edge
  // just clockwise of h's twin.
  const upper = (dx: number, dy: number): number => (dy > 0 || (dy === 0 && dx > 0) ? 0 : 1);
  for (let v = 0; v < V; v++) {
    const o = out[v];
    if (!o) continue;
    const x = vx[v]!, y = vy[v]!;
    o.sort((p, q) => {
      const px = vx[hs[p]!.to]! - x, py = vy[hs[p]!.to]! - y, qx = vx[hs[q]!.to]! - x, qy = vy[hs[q]!.to]! - y;
      return upper(px, py) - upper(qx, qy) || qx * py - px * qy;
    });
    for (let i = 0; i < o.length; i++) hs[hs[o[(i + 1) % o.length]!]!.twin]!.next = o[i]!;
  }
  label(hs, out, vx, vy);
  const rings = trace(hs, keep, vx, vy);
  return { polygons: assemble(rings), stats: { segments: owner.length, vertices: V, edges: hs.length / 2 } };
}

/** Give every half-edge the winding numbers of the face on its left. */
function label(hs: Half[], out: number[][], vx: number[], vy: number[]): void {
  const V = vx.length, comp = new Int32Array(V).fill(-1);
  const roots: number[] = [];
  for (let v = 0; v < V; v++) {
    if (!out[v] || comp[v] !== -1) continue;
    const c = roots.length, stack = [v];
    let left = v;
    comp[v] = c;
    while (stack.length) {
      const u = stack.pop()!;
      if (vx[u]! < vx[left]! || (vx[u] === vx[left] && vy[u]! < vy[left]!)) left = u;
      for (const h of out[u]!) {
        const w = hs[h]!.to;
        if (comp[w] === -1) { comp[w] = c; stack.push(w); }
      }
    }
    roots.push(left);
  }
  // Windings just left of each component's leftmost vertex come from a ray towards -x.
  const start = roots.map(() => [0, 0] as [number, number]);
  if (roots.length > 1) castRays(hs, comp, roots, start, vx, vy);
  for (let c = 0; c < roots.length; c++) {
    const v = roots[c]!, o = out[v]!;
    // All edges at the leftmost vertex point into x >= 0. The face to its west lies to the left of the
    // edge with the largest angle in (-90, 90].
    let best = o[0]!;
    for (const h of o) {
      const e = hs[h]!, f = hs[best]!;
      const cr = (vx[f.to]! - vx[v]!) * (vy[e.to]! - vy[v]!) - (vy[f.to]! - vy[v]!) * (vx[e.to]! - vx[v]!);
      if (cr > 0) best = h;
    }
    const seed = (h: number, wa: number, wb: number, stack: number[]): void => {
      for (let g = h; Number.isNaN(hs[g]!.wa); g = hs[g]!.next) {
        hs[g]!.wa = wa; hs[g]!.wb = wb;
        stack.push(g);
      }
    };
    const stack: number[] = [];
    seed(best, start[c]![0], start[c]![1], stack);
    while (stack.length) {
      const g = hs[stack.pop()!]!, t = hs[g.twin]!;
      if (Number.isNaN(t.wa)) seed(g.twin, g.wa - g.dwa, g.wb - g.dwb, stack);
    }
  }
}

function castRays(hs: Half[], comp: Int32Array, roots: number[], start: [number, number][], vx: number[], vy: number[]): void {
  // Bucket edges by y so that each ray looks only at edges spanning its row.
  let y0 = Infinity, y1 = -Infinity;
  for (const h of hs) { y0 = Math.min(y0, vy[h.from]!); y1 = Math.max(y1, vy[h.from]!); }
  const nb = Math.min(4096, Math.max(1, Math.floor(Math.sqrt(hs.length)))), w = (y1 - y0 + 1) / nb;
  const rows: number[][] = Array.from({ length: nb }, () => []);
  for (let i = 0; i < hs.length; i += 2) {
    const h = hs[i]!, a = vy[h.from]!, b = vy[h.to]!;
    const r1 = Math.floor((Math.max(a, b) - y0) / w);
    for (let r = Math.floor((Math.min(a, b) - y0) / w); r <= r1; r++) rows[r]!.push(i);
  }
  roots.forEach((v, c) => {
    const px = vx[v]!, py = vy[v]!;
    for (const i of rows[Math.floor((py - y0) / w)]!) {
      const h = hs[i]!;
      if (comp[h.from] === c) continue;
      const ay = vy[h.from]!, by = vy[h.to]!;
      if (ay > py === by > py) continue;
      const ax = vx[h.from]!, bx = vx[h.to]!;
      const cr = (bx - ax) * (py - ay) - (by - ay) * (px - ax);
      // Walking east from minus infinity, an upward edge is crossed from its left to its right.
      if (by > ay) { if (cr < 0) { start[c]![0] -= h.dwa; start[c]![1] -= h.dwb; } }
      else if (cr > 0) { start[c]![0] += h.dwa; start[c]![1] += h.dwb; }
    }
  });
}

interface Traced { loops: Pt[][] }

/** Walk the boundary with the kept region on the left, cutting loops wherever a vertex repeats. */
function trace(hs: Half[], keep: FacePredicate, vx: number[], vy: number[]): Traced[] {
  const on = hs.map(h => keep(h.wa, h.wb));
  const boundary = hs.map((h, i) => on[i]! && !on[h.twin]!);
  const done = new Uint8Array(hs.length);
  const res: Traced[] = [];
  for (let s = 0; s < hs.length; s++) {
    if (!boundary[s] || done[s]) continue;
    const path: number[] = [], at = new Map<number, number>(), loops: Pt[][] = [];
    let h = s;
    do {
      done[h] = 1;
      const v = hs[h]!.from, k = at.get(v);
      if (k !== undefined) {
        loops.push(path.splice(k).map(u => [vx[u]!, vy[u]!] as Pt));
        // Forget the vertices that left with the loop.
        for (const [u, i] of at) if (i >= k) at.delete(u);
      }
      at.set(v, path.length);
      path.push(v);
      // Continue round the kept region: skip over interior edges at the far vertex.
      let n = hs[h]!.next;
      while (!boundary[n]) n = hs[hs[n]!.twin]!.next;
      h = n;
    } while (h !== s);
    if (path.length) loops.push(path.map(u => [vx[u]!, vy[u]!] as Pt));
    res.push({ loops });
  }
  return res;
}

function area2(r: readonly Pt[]): number {
  // Offsets from the first vertex keep every product below 2^50; partial sums stay exact for grid input.
  let s = 0;
  const [ox, oy] = r[0]!;
  for (let i = 1; i + 1 < r.length; i++) s += (r[i]![0] - ox) * (r[i + 1]![1] - oy) - (r[i + 1]![0] - ox) * (r[i]![1] - oy);
  return s;
}

function dropCollinear(r: Pt[]): Pt[] {
  const n = r.length, o: Pt[] = [];
  for (let i = 0; i < n; i++) {
    const p = r[(i + n - 1) % n]!, q = r[i]!, t = r[(i + 1) % n]!;
    if ((q[0] - p[0]) * (t[1] - q[1]) !== (q[1] - p[1]) * (t[0] - q[0])) o.push(q);
  }
  return o;
}

/** Sort loops into shells and holes, and put each hole into the smallest shell around it. */
function assemble(traced: Traced[]): MultiPolygon {
  const shells: { ring: Pt[]; area: number; holes: Pt[][]; box: ReturnType<typeof boxOf> }[] = [];
  const holes: Pt[][] = [];
  for (const t of traced) {
    for (const raw of t.loops) {
      const ring = dropCollinear(raw);
      if (ring.length < 3) continue;
      const a = area2(ring);
      if (a > 0) shells.push({ ring, area: a, holes: [], box: boxOf(ring) });
      else if (a < 0) holes.push(ring);
    }
  }
  for (const h of holes) {
    const hb = boxOf(h);
    let best: (typeof shells)[number] | null = null;
    for (const s of shells) {
      if (s.box.x0 > hb.x0 || s.box.x1 < hb.x1 || s.box.y0 > hb.y0 || s.box.y1 < hb.y1) continue;
      if (best && best.area <= s.area) continue;
      // No edge is shared between loops, so the midpoint of a hole edge is never on a shell.
      if (evenOdd2(s.ring, h[0]![0] + h[1]![0], h[0]![1] + h[1]![1])) best = s;
    }
    if (best) best.holes.push(h);
  }
  return shells.map(s => [s.ring, ...s.holes]);
}

/** Even-odd test of the point (x2/2, y2/2), exact for grid coordinates. */
function evenOdd2(r: readonly Pt[], x2: number, y2: number): boolean {
  let c = false;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const ay = 2 * r[j]![1], by = 2 * r[i]![1];
    if (ay > y2 === by > y2) continue;
    const ax = 2 * r[j]![0], bx = 2 * r[i]![0];
    const cr = (bx - ax) * (y2 - ay) - (by - ay) * (x2 - ax);
    if (by > ay ? cr > 0 : cr < 0) c = !c;
  }
  return c;
}

export interface OverlayOptions {
  rule?: FillRule;
  /** Grid spacing; must be a power of two large enough for the data's extent. Chosen automatically if absent. */
  grid?: number;
}

const flat = (mp: MultiPolygon): Ring[] => mp.flatMap(p => p.map(r => openRing(r)));

/** Finest power-of-two grid on which all the coordinates fit. */
export function gridFor(ring: Iterable<Pt>): { x: number; y: number; step: number } {
  const b = boxOf(ring);
  if (!(b.x1 >= b.x0)) return { x: 0, y: 0, step: 1 };
  const half = Math.max(b.x1 - b.x0, b.y1 - b.y0) / 2;
  let step = half === 0 ? 1 : 2 ** Math.ceil(Math.log2(half / (GRID_LIMIT * 0.75)));
  if (!Number.isFinite(step) || step === 0) step = 2 ** -1000;
  const snap = (v: number): number => Math.round(v / step) * step;
  return { x: snap((b.x0 + b.x1) / 2), y: snap((b.y0 + b.y1) / 2), step };
}

/** Boolean operation on floating-point polygons. The result lies on a grid about 2^-25 of the data's extent. */
export function overlay(a: MultiPolygon, b: MultiPolygon, op: Op, opt: OverlayOptions = {}): MultiPolygon {
  const A = flat(a), B = flat(b), rule = opt.rule ?? 'evenodd';
  const all: Pt[] = [];
  for (const r of [...A, ...B]) for (const p of r) {
    if (!Number.isFinite(p[0]) || !Number.isFinite(p[1])) throw new RangeError('coordinates must be finite');
    all.push(p);
  }
  if (!all.length) return [];
  const g = gridFor(all);
  if (opt.grid !== undefined) {
    if (!(opt.grid >= g.step)) throw new RangeError(`grid is too fine for this extent; use at least ${g.step}`);
    g.step = opt.grid; g.x = Math.round(g.x / g.step) * g.step; g.y = Math.round(g.y / g.step) * g.step;
  }
  const to = (r: Ring): Ring => r.map(p => [Math.round((p[0] - g.x) / g.step) + 0, Math.round((p[1] - g.y) / g.step) + 0]);
  const res = overlayGrid(A.map(to), B.map(to), opPredicate(op, rule));
  return res.polygons.map(p => p.map(r => r.map(q => [q[0] * g.step + g.x, q[1] * g.step + g.y])));
}

/** Union of many polygons at once. */
export function unionAll(list: readonly MultiPolygon[], rule: FillRule = 'nonzero'): MultiPolygon {
  return overlay(list.flat(), [], 'union', { rule });
}
