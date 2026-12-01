import { MinHeap } from '../core/heap.js';
import { Rng } from '../core/rng.js';
import { cross3, dot3, toLonLat, type V3 } from '../geom/sphere.js';
import type { Pt } from '../geom/types.js';
import { Names } from './names.js';

export interface PlanetCountry { name: string; colour: number; /** Rings in degrees, interior on the left. */ rings: Pt[][]; capital: Pt }
export interface Planet { countries: PlanetCountry[]; coast: Pt[][]; borders: Pt[][] }

const unit = (v: V3): V3 => { const l = Math.hypot(...v); return [v[0] / l, v[1] / l, v[2] / l]; };

/** Icosahedron subdivided `level` times. */
function icosphere(level: number): { v: V3[]; f: [number, number, number][] } {
  const g = (1 + Math.sqrt(5)) / 2, v: V3[] = [];
  for (const a of [-1, 1]) for (const b of [-g, g]) v.push(unit([0, a, b]), unit([a, b, 0]), unit([b, 0, a]));
  let f: [number, number, number][] = [];
  for (let i = 0; i < 12; i++) for (let j = i + 1; j < 12; j++) for (let k = j + 1; k < 12; k++) {
    if (dot3(v[i]!, v[j]!) < 0.4 || dot3(v[j]!, v[k]!) < 0.4 || dot3(v[i]!, v[k]!) < 0.4) continue;
    f.push(dot3(cross3(v[i]!, v[j]!), v[k]!) > 0 ? [i, j, k] : [i, k, j]);
  }
  for (let s = 0; s < level; s++) {
    const mid = new Map<string, number>(), m = (a: number, b: number): number => {
      const k = a < b ? `${a},${b}` : `${b},${a}`;
      let i = mid.get(k);
      if (i === undefined) { i = v.length; mid.set(k, i); v.push(unit([v[a]![0] + v[b]![0], v[a]![1] + v[b]![1], v[a]![2] + v[b]![2]])); }
      return i;
    };
    f = f.flatMap(([a, b, c]) => { const x = m(a, b), y = m(b, c), z = m(c, a); return [[a, x, z], [x, b, y], [z, y, c], [x, y, z]] as [number, number, number][]; });
  }
  return { v, f };
}

/** Sum of random plane waves: smooth noise on the sphere with no seams or poles. */
function waves(r: Rng, n: number, freq: number): (p: V3) => number {
  const w = Array.from({ length: n }, () => ({ d: unit([r.normal(), r.normal(), r.normal()]), f: freq * r.range(0.6, 1.4), p: r.range(0, 6.283) }));
  return p => w.reduce((s, k) => s + Math.sin(dot3(p, k.d) * k.f + k.p), 0) / Math.sqrt(n);
}

/**
 * An invented planet. Mesh vertices are sea or belong to a country (grown from seeds by noisy shortest paths);
 * outlines run through edge points and triangle centres where labels differ, so neighbouring countries share
 * every border vertex exactly and the map is a true coverage of the sphere.
 */
export function generatePlanet(seed: number, level = 5, count = 26): Planet {
  const r = new Rng(seed), names = new Names(seed + 1), { v, f } = icosphere(level);
  const a = waves(r, 14, 2.1), b = waves(r, 18, 6), c = waves(r, 24, 15), d = waves(r, 30, 36), h = v.map(p => a(p) + 0.55 * b(p) + 0.3 * c(p) + 0.2 * d(p) - 0.45);
  const nb: number[][] = v.map(() => []);
  for (const t of f) for (let i = 0; i < 3; i++) nb[t[i]!]!.push(t[(i + 1) % 3]!);
  const label = new Int32Array(v.length).fill(-1), dist = new Float64Array(v.length).fill(Infinity), heap = new MinHeap();
  const land = h.flatMap((x, i) => (x > 0 ? [i] : [])), seeds: number[] = [];
  for (let k = 0; k < count && land.length; k++) {
    let best = -1, bd = -1;
    for (let tries = 0; tries < 24; tries++) {
      const s = r.pick(land), d = seeds.reduce((m, q) => Math.min(m, 1 - dot3(v[q]!, v[s]!)), 9);
      if (d > bd) { bd = d; best = s; }
    }
    seeds.push(best); dist[best] = 0; label[best] = k; heap.push(0, best);
  }
  const rough = v.map(() => r.range(0.4, 2));
  while (heap.size) {
    const key = heap.minKey, u = heap.pop();
    if (key > dist[u]!) continue;
    for (const w of nb[u]!) {
      if (h[w]! <= 0) continue;
      const d = key + rough[w]! * Math.acos(Math.min(1, dot3(v[u]!, v[w]!)));
      if (d < dist[w]!) { dist[w] = d; label[w] = label[u]!; heap.push(d, w); }
    }
  }
  // Islets no seed reached join the nearest country seed across the water.
  for (const i of land) if (label[i] === -1) label[i] = seeds.reduce((m, q, k) => (dot3(v[q]!, v[i]!) > dot3(v[seeds[m]!]!, v[i]!) ? k : m), 0);

  const edgePoint = new Map<string, V3>();
  const ep = (i: number, j: number): string => {
    const k = i < j ? `${i},${j}` : `${j},${i}`;
    if (!edgePoint.has(k)) {
      const coast = h[i]! > 0 !== h[j]! > 0, t = coast ? Math.max(0.12, Math.min(0.88, h[i]! / (h[i]! - h[j]!))) : 0.5;
      const p = v[i]!, q = v[j]!;
      edgePoint.set(k, unit([p[0] + t * (q[0] - p[0]), p[1] + t * (q[1] - p[1]), p[2] + t * (q[2] - p[2])]));
    }
    return k;
  };
  const at = new Map<string, Pt>(), pos = (k: string, p: V3): string => { if (!at.has(k)) { const q = toLonLat(p); at.set(k, q); } return k; };
  // Directed outline pieces per label, with that label on the left, and undirected coast/border pieces.
  const next = new Map<number, Map<string, string[]>>();
  const coastSeg: [string, string][] = [], borderSeg: [string, string][] = [];
  const add = (l: number, x: string, y: string): void => {
    if (l < 0) return;
    let m = next.get(l);
    if (!m) { m = new Map(); next.set(l, m); }
    const e = m.get(x);
    if (e) e.push(y); else m.set(x, [y]);
  };
  f.forEach((t, ti) => {
    const L = t.map(i => label[i]!);
    if (L[0] === L[1] && L[1] === L[2]) return;
    const sep = (x: string, y: string, left: number, right: number): void => {
      add(left, x, y); add(right, y, x);
      (left < 0 || right < 0 ? coastSeg : borderSeg).push([x, y]);
    };
    const E = [0, 1, 2].map(i => { const k = ep(t[i]!, t[(i + 1) % 3]!); return pos(k, edgePoint.get(k)!); });
    if (L[0] !== L[1] && L[1] !== L[2] && L[2] !== L[0]) {
      const m = pos(`t${ti}`, unit([0, 1, 2].map(k => edgePoint.get(E[0]!)![k]! + edgePoint.get(E[1]!)![k]! + edgePoint.get(E[2]!)![k]!) as unknown as V3));
      // Walking inwards from edge i, corner i is on the left (the triangle runs counter-clockwise).
      for (let i = 0; i < 3; i++) sep(E[i]!, m, L[i]!, L[(i + 1) % 3]!);
    } else {
      // One corner stands alone: a single piece cuts it off.
      const i = L[0] === L[1] ? 2 : L[1] === L[2] ? 0 : 1;
      sep(E[i]!, E[(i + 2) % 3]!, L[i]!, L[(i + 1) % 3]!);
    }
  });
  const countries: PlanetCountry[] = [];
  for (const [l, m] of [...next].sort((p, q) => p[0] - q[0])) {
    const rings: Pt[][] = [];
    for (const start of [...m.keys()]) {
      while (m.get(start)?.length) {
        const ring: string[] = [];
        let k = start;
        do { ring.push(k); const o = m.get(k)!; k = o.pop()!; } while (k !== start);
        if (ring.length > 2) rings.push(ring.map(q => at.get(q)!));
      }
    }
    countries.push({ name: names.country(), colour: 0, rings, capital: toLonLat(v[seeds[l]!]!) });
  }
  colourCountries(countries, borderSeg, at);
  return { countries, coast: chain(coastSeg, at), borders: chain(borderSeg, at) };
}

/** Greedy colouring so that neighbours differ. */
function colourCountries(cs: PlanetCountry[], borders: [string, string][], at: Map<string, Pt>): void {
  const on = new Map<string, Set<number>>();
  cs.forEach((c, i) => { for (const r of c.rings) for (const p of r) { const k = p.join(); (on.get(k) ?? on.set(k, new Set()).get(k)!).add(i); } });
  const adj = cs.map(() => new Set<number>());
  for (const s of borders) for (const k of s) {
    const set = [...(on.get(at.get(k)!.join()) ?? [])];
    for (const a of set) for (const b of set) if (a !== b) adj[a]!.add(b);
  }
  cs.forEach((c, i) => {
    const used = new Set([...adj[i]!].filter(j => j < i).map(j => cs[j]!.colour));
    let k = 0;
    while (used.has(k)) k++;
    c.colour = k;
  });
}

/** Join undirected pieces into polylines that break at junctions. */
function chain(segs: [string, string][], at: Map<string, Pt>): Pt[][] {
  const nb = new Map<string, string[]>();
  for (const [a, b] of segs) { (nb.get(a) ?? nb.set(a, []).get(a)!).push(b); (nb.get(b) ?? nb.set(b, []).get(b)!).push(a); }
  const done = new Set<string>(), key = (a: string, b: string): string => (a < b ? `${a}|${b}` : `${b}|${a}`), out: Pt[][] = [];
  const walk = (a: string, b: string): void => {
    if (done.has(key(a, b))) return;
    const line = [at.get(a)!];
    for (;;) {
      done.add(key(a, b));
      line.push(at.get(b)!);
      const n = nb.get(b)!;
      if (n.length !== 2) break;
      const c = n[0] === a ? n[1]! : n[0]!;
      if (done.has(key(b, c))) break;
      a = b; b = c;
    }
    out.push(line);
  };
  for (const [a, n] of nb) if (n.length !== 2) for (const b of n) walk(a, b);
  for (const [a, n] of nb) for (const b of n) walk(a, b);
  return out;
}
