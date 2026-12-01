import { orient } from './predicates.js';
import type { MultiPolygon, Pt } from './types.js';
import { openRing } from './types.js';

/** Polygons decomposed into arcs so that shared borders are stored once. A negative reference ~i is arc i reversed. */
export interface Topology {
  readonly arcs: Pt[][];
  /** For each object, polygon, ring: signed arc references in order. */
  readonly objects: number[][][][];
}

export function buildTopology(objects: readonly MultiPolygon[]): Topology {
  const k = (p: Pt): string => `${p[0]},${p[1]}`;
  // A vertex is a junction when the set of its ring neighbours differs between visits.
  const pair = new Map<string, string>(), junction = new Set<string>();
  for (const o of objects) for (const p of o) for (const r0 of p) {
    const r = openRing(r0), n = r.length;
    for (let i = 0; i < n; i++) {
      const a = k(r[(i + n - 1) % n]!), b = k(r[(i + 1) % n]!), v = k(r[i]!), s = a < b ? `${a}|${b}` : `${b}|${a}`;
      const was = pair.get(v);
      if (was === undefined) pair.set(v, s);
      else if (was !== s) junction.add(v);
    }
  }
  const arcs: Pt[][] = [], index = new Map<string, number>();
  const ref = (pts: Pt[]): number => {
    const f = pts.map(k).join(';'), hit = index.get(f);
    if (hit !== undefined) return hit;
    const back = index.get(pts.map(k).reverse().join(';'));
    if (back !== undefined) return ~back;
    index.set(f, arcs.length);
    arcs.push(pts);
    return arcs.length - 1;
  };
  const out = objects.map(o => o.map(p => p.map(r0 => {
    const r = openRing(r0), n = r.length;
    let s = r.findIndex(v => junction.has(k(v)));
    if (s < 0) {
      // A free-standing ring: start at its smallest vertex so that equal rings give equal arcs.
      s = 0;
      for (let i = 1; i < n; i++) if (r[i]![0] < r[s]![0] || (r[i]![0] === r[s]![0] && r[i]![1] < r[s]![1])) s = i;
    }
    const refs: number[] = [];
    let cur: Pt[] = [r[s]!];
    for (let i = 1; i <= n; i++) {
      const v = r[(s + i) % n]!;
      cur.push(v);
      if (i === n || junction.has(k(v))) { refs.push(ref(cur)); cur = [v]; }
    }
    return refs;
  })));
  return { arcs, objects: out };
}

export function ringFromArcs(t: Topology, refs: readonly number[]): Pt[] {
  const out: Pt[] = [];
  for (const i of refs) {
    const a = i < 0 ? [...t.arcs[~i]!].reverse() : t.arcs[i]!;
    for (let j = 0; j + 1 < a.length; j++) out.push(a[j]!);
  }
  return out;
}

export function fromTopology(t: Topology): MultiPolygon[] {
  return t.objects.map(o => o.map(p => p.map(r => ringFromArcs(t, r))));
}

/**
 * Visvalingam-Whyatt simplification of a whole coverage. A vertex is removed only when the triangle it
 * spans holds no other live vertex and the new edge does not already exist, so no arcs can cross,
 * shared borders stay shared, and no ring collapses.
 */
export function simplify(objects: readonly MultiPolygon[], minArea: number): MultiPolygon[] {
  const t = buildTopology(objects);
  interface Node { x: number; y: number; prev: number; next: number; alive: boolean; arc: number; ver: number }
  const ns: Node[] = [];
  const live: number[] = [];
  t.arcs.forEach((a, arc) => {
    a.forEach((p, i) => ns.push({ x: p[0], y: p[1], prev: i ? ns.length - 1 : -1, next: i + 1 < a.length ? ns.length + 1 : -1, alive: true, arc, ver: 0 }));
    live.push(a.length);
  });
  const ek = (a: Node, b: Node): string => (a.x < b.x || (a.x === b.x && a.y < b.y) ? `${a.x},${a.y};${b.x},${b.y}` : `${b.x},${b.y};${a.x},${a.y}`);
  const edges = new Set<string>();
  for (const n of ns) if (n.next >= 0) edges.add(ek(n, ns[n.next]!));
  // Bucket grid of vertices for the emptiness test.
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const n of ns) { x0 = Math.min(x0, n.x); x1 = Math.max(x1, n.x); y0 = Math.min(y0, n.y); y1 = Math.max(y1, n.y); }
  const G = Math.max(1, Math.floor(Math.sqrt(ns.length / 2))), w = Math.max(x1 - x0, y1 - y0) / G || 1;
  const cell = (v: number, o: number): number => Math.max(0, Math.min(G, Math.floor((v - o) / w)));
  const grid = new Map<number, number[]>();
  ns.forEach((n, i) => {
    const c = cell(n.x, x0) * (G + 1) + cell(n.y, y0), l = grid.get(c);
    if (l) l.push(i); else grid.set(c, [i]);
  });
  const blocked = (i: number): boolean => {
    const q = ns[i]!, p = ns[q.prev]!, r = ns[q.next]!;
    if (edges.has(ek(p, r)) || (p.x === r.x && p.y === r.y)) return true;
    const o = orient(p.x, p.y, q.x, q.y, r.x, r.y);
    const lx = Math.min(p.x, q.x, r.x), hx = Math.max(p.x, q.x, r.x), ly = Math.min(p.y, q.y, r.y), hy = Math.max(p.y, q.y, r.y);
    for (let cx = cell(lx, x0); cx <= cell(hx, x0); cx++) for (let cy = cell(ly, y0); cy <= cell(hy, y0); cy++) {
      for (const j of grid.get(cx * (G + 1) + cy) ?? []) {
        const v = ns[j]!;
        if (!v.alive || j === i || v.x < lx || v.x > hx || v.y < ly || v.y > hy) continue;
        if ((v.x === p.x && v.y === p.y) || (v.x === r.x && v.y === r.y) || (v.x === q.x && v.y === q.y)) continue;
        const a = orient(p.x, p.y, q.x, q.y, v.x, v.y) * o, b = orient(q.x, q.y, r.x, r.y, v.x, v.y) * o, c = orient(r.x, r.y, p.x, p.y, v.x, v.y) * o;
        if (a >= 0 && b >= 0 && c >= 0) return true;
      }
    }
    return false;
  };
  const areaAt = (i: number): number => {
    const q = ns[i]!, p = ns[q.prev]!, r = ns[q.next]!;
    return Math.abs((q.x - p.x) * (r.y - p.y) - (r.x - p.x) * (q.y - p.y)) / 2;
  };
  const heap: { a: number; i: number; ver: number }[] = [];
  const push = (i: number, floor: number): void => {
    const n = ns[i]!;
    if (n.prev < 0 || n.next < 0) return;
    const e = { a: Math.max(floor, areaAt(i)), i, ver: ++n.ver };
    let k = heap.push(e) - 1;
    while (k > 0 && heap[(k - 1) >> 1]!.a > e.a) { heap[k] = heap[(k - 1) >> 1]!; k = (k - 1) >> 1; }
    heap[k] = e;
  };
  ns.forEach((_, i) => push(i, 0));
  while (heap.length) {
    const top = heap[0]!, e = heap.pop()!;
    if (heap.length) {
      let k = 0;
      for (;;) {
        let c = 2 * k + 1;
        if (c >= heap.length) break;
        if (c + 1 < heap.length && heap[c + 1]!.a < heap[c]!.a) c++;
        if (heap[c]!.a >= e.a) break;
        heap[k] = heap[c]!; k = c;
      }
      heap[k] = e;
    }
    if (top.a > minArea) break;
    const n = ns[top.i]!;
    if (!n.alive || n.ver !== top.ver) continue;
    const a = t.arcs[n.arc]!, closed = a[0]![0] === a[a.length - 1]![0] && a[0]![1] === a[a.length - 1]![1];
    if (closed && live[n.arc]! <= 4) continue;
    if (blocked(top.i)) continue;
    const p = ns[n.prev]!, r = ns[n.next]!;
    n.alive = false;
    live[n.arc]!--;
    edges.delete(ek(p, n)); edges.delete(ek(n, r)); edges.add(ek(p, r));
    p.next = n.next; r.prev = n.prev;
    push(n.prev, top.a); push(n.next, top.a);
  }
  let o = 0;
  const arcs = t.arcs.map(a => {
    const keep: Pt[] = [];
    for (let i = 0; i < a.length; i++) if (ns[o + i]!.alive) keep.push(a[i]!);
    o += a.length;
    return keep;
  });
  return fromTopology({ arcs, objects: t.objects });
}

/** Douglas-Peucker for a single line. */
export function simplifyLine(pts: readonly Pt[], tol: number): Pt[] {
  if (pts.length < 3) return [...pts];
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const st: [number, number][] = [[0, pts.length - 1]];
  while (st.length) {
    const [a, b] = st.pop()!, [ax, ay] = pts[a]!, [bx, by] = pts[b]!, dx = bx - ax, dy = by - ay, l = dx * dx + dy * dy;
    let m = tol * tol, mi = -1;
    for (let i = a + 1; i < b; i++) {
      const [x, y] = pts[i]!, t = l === 0 ? 0 : Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / l));
      const d = (ax + t * dx - x) ** 2 + (ay + t * dy - y) ** 2;
      if (d > m) { m = d; mi = i; }
    }
    if (mi >= 0) { keep[mi] = 1; st.push([a, mi], [mi, b]); }
  }
  return pts.filter((_, i) => keep[i]);
}
