import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MinHeap } from '../src/core/heap.js';
import { Rng } from '../src/core/rng.js';
import { pointInPolygon } from '../src/geom/algorithms.js';
import { ContractionHierarchy } from '../src/network/ch.js';
import { CustomisableRoutes } from '../src/network/crp.js';
import { components, RoadNetwork, SearchGraph, type Edge, type Turn } from '../src/network/graph.js';
import { isochrone, reachable } from '../src/network/isochrone.js';
import { MapMatcher } from '../src/network/match.js';
import { astar, dijkstra, distances, Landmarks, type PathResult } from '../src/network/search.js';
import { generateCity } from '../src/network/streets.js';
import { earliestArrival, Profile } from '../src/network/timedep.js';
import { improveTour, solveTsp, solveVrp, tourLength, tourLowerBound } from '../src/network/tours.js';
import { buildTimetable, connectionScan, generateTransit, raptor, type Route, type Timetable } from '../src/network/transit.js';

/** Random network with integer times, parallel edges, loops and turn restrictions. */
function randomNet(r: Rng, n: number, m: number): RoadNetwork {
  const x = Array.from({ length: n }, () => r.range(0, 1000)), y = Array.from({ length: n }, () => r.range(0, 1000));
  const edges: Edge[] = Array.from({ length: m }, () => {
    const from = r.int(0, n - 1), to = r.int(0, n - 1), d = Math.hypot(x[from]! - x[to]!, y[from]! - y[to]!);
    return { from, to, length: d, time: Math.ceil(d / 10) + r.int(0, 8), kind: 0 };
  });
  const turns: Turn[] = [];
  edges.forEach((e, i) => edges.forEach((f, j) => { if (f.from === e.to && r.bool(0.3)) turns.push({ from: i, to: j, cost: r.pick([Infinity, 3, 11]) }); }));
  return new RoadNetwork(x, y, edges, turns);
}

/** Bellman-Ford on the original edges and turn list, independent of the state graph. */
function reference(net: RoadNetwork, turns: Map<string, number>, s: number, t: number): number {
  const at = net.edges.map(e => (e.from === s ? e.time : Infinity));
  for (let ch = true; ch;) {
    ch = false;
    net.edges.forEach((e, i) => net.edges.forEach((f, j) => {
      if (f.from !== e.to || at[i] === Infinity) return;
      const c = at[i]! + f.time + (turns.get(`${i},${j}`) ?? 0);
      if (c < at[j]!) { at[j] = c; ch = true; }
    }));
  }
  return Math.min(Infinity, ...net.edges.map((e, i) => (e.to === t ? at[i]! : Infinity)));
}

function checkPath(net: RoadNetwork, p: PathResult, s: number, t: number): void {
  assert.equal(net.edges[p.path[0]!]!.from, s);
  assert.equal(net.edges[p.path.at(-1)!]!.to, t);
  let c = net.edges[p.path[0]!]!.time;
  const g = net.states;
  for (let i = 1; i < p.path.length; i++) {
    let w = Infinity;
    for (let k = g.first[p.path[i - 1]!]!; k < g.first[p.path[i - 1]! + 1]!; k++) if (g.head[k] === p.path[i]) w = Math.min(w, g.weight[k]!);
    c += w;
  }
  assert.ok(Math.abs(c - p.cost) < 1e-6, `${c} ${p.cost}`);
}

test('Dijkstra with turn restrictions matches Bellman-Ford over edge pairs', () => {
  const r = new Rng(1);
  for (let c = 0; c < 120; c++) {
    const n = r.int(3, 10), m = r.int(4, 24);
    const x = Array.from({ length: n }, () => r.next()), y = Array.from({ length: n }, () => r.next());
    const edges: Edge[] = Array.from({ length: m }, () => ({ from: r.int(0, n - 1), to: r.int(0, n - 1), length: 1, time: r.int(0, 20), kind: 0 }));
    const turns: Turn[] = [], map = new Map<string, number>();
    edges.forEach((e, i) => edges.forEach((f, j) => { if (f.from === e.to && r.bool(0.35)) { const cost = r.pick([Infinity, 1, 9]); turns.push({ from: i, to: j, cost }); map.set(`${i},${j}`, cost); } }));
    const net = new RoadNetwork(x, y, edges, turns);
    for (let q = 0; q < 10; q++) {
      const s = r.int(0, n - 1), t = r.int(0, n - 1);
      const d = dijkstra(net.states, net.sources(s), net.targets(t));
      assert.equal(d.cost, reference(net, map, s, t));
      if (d.path.length) checkPath(net, d, s, t);
    }
  }
});

test('A*, ALT, contraction hierarchies and CRP match Dijkstra on many random graphs with restrictions', () => {
  const r = new Rng(2);
  let reached = 0;
  for (let c = 0; c < 150; c++) {
    const n = r.int(5, 60), net = randomNet(r, n, r.int(n, 4 * n)), g = net.states, v = net.maxSpeed() || 1;
    const ch = new ContractionHierarchy(g, r.pick([1, 5, 50])), crp = new CustomisableRoutes(g, r.int(3, 20)), lm = new Landmarks(g, 4);
    const w2 = Float64Array.from(g.weight, w => w + r.int(0, 30)), g2 = new SearchGraph(g.n, pairs(g, w2));
    for (let q = 0; q < 25; q++) {
      const s = r.int(0, n - 1), t = r.int(0, n - 1), src = net.sources(s), tgt = net.targets(t), d = dijkstra(g, src, tgt);
      for (const [name, p] of [['astar', astar(g, src, tgt, v)], ['alt', lm.query(src, tgt)], ['ch', ch.query(src, tgt)], ['crp', crp.query(src, tgt)]] as const) {
        assert.ok(p.cost === d.cost || Math.abs(p.cost - d.cost) < 1e-9, `${name} case ${c}: ${p.cost} vs ${d.cost}`);
        if (p.path.length) checkPath(net, p, s, t); else assert.equal(d.path.length, 0);
      }
      if (d.path.length) reached++;
    }
    // New weights need only customisation, not a new partition.
    crp.customise(w2);
    for (let q = 0; q < 10; q++) {
      const src = net.sources(r.int(0, n - 1)), tgt = net.targets(r.int(0, n - 1));
      assert.equal(crp.query(src, tgt).cost, dijkstra(g2, src, tgt).cost);
    }
  }
  assert.ok(reached > 1500);
});

function pairs(g: SearchGraph, w: Float64Array): [number, number, number][] {
  const out: [number, number, number][] = [];
  for (let u = 0; u < g.n; u++) for (let k = g.first[u]!; k < g.first[u + 1]!; k++) out.push([u, g.head[k]!, w[k]!]);
  return out;
}

test('generated city: connected, all engines agree, and speedups settle fewer states', () => {
  const { net } = generateCity(7, 34, 26), g = net.states, r = new Rng(3);
  assert.equal(new Set(components(new SearchGraph(net.n, net.edges.map(e => [e.from, e.to, 1])))).size, 1);
  const ch = new ContractionHierarchy(g), crp = new CustomisableRoutes(g), lm = new Landmarks(g, 8), v = net.maxSpeed();
  const sum = { d: 0, a: 0, l: 0, c: 0, p: 0 };
  for (let q = 0; q < 150; q++) {
    const s = r.int(0, net.n - 1), t = r.int(0, net.n - 1), src = net.sources(s), tgt = net.targets(t);
    if (s === t) continue;
    const d = dijkstra(g, src, tgt), a = astar(g, src, tgt, v), l = lm.query(src, tgt), c = ch.query(src, tgt), p = crp.query(src, tgt);
    for (const x of [a, l, c, p]) { assert.ok(Math.abs(x.cost - d.cost) < 1e-6 || x.cost === d.cost); if (x.path.length) checkPath(net, x, s, t); }
    sum.d += d.settled; sum.a += a.settled; sum.l += l.settled; sum.c += c.settled; sum.p += p.settled;
  }
  assert.ok(sum.a < sum.d * 0.8 && sum.l < sum.a && sum.c < sum.d * 0.2 && sum.p < sum.d * 0.8, JSON.stringify(sum));
});

test('time-dependent routing matches label correction, with and without the A* bound', () => {
  const p = [new Profile([0, 6 * 3600, 8 * 3600, 10 * 3600], [1, 1, 2.2, 1]), new Profile([0, 43200], [0.8, 1.3])];
  assert.ok(Math.abs(p[0]!.at(7 * 3600) - 1.6) < 1e-12); assert.equal(p[0]!.at(86400 * 3 + 8 * 3600), 2.2);
  assert.equal(new Profile([0, 10], [1, 100]).isFifo(1), true); assert.equal(new Profile([0, 10], [100, 1]).isFifo(50), false);
  const { net } = generateCity(5, 14, 12), r = new Rng(4), v = net.maxSpeed();
  for (let q = 0; q < 40; q++) {
    const s = r.int(0, net.n - 1), t = r.int(0, net.n - 1), at = r.range(5 * 3600, 11 * 3600);
    const time = (e: number, w: number): number => net.edges[e]!.time * (net.edges[e]!.profile === undefined ? 1 : p[net.edges[e]!.profile!]!.at(w));
    const arr = net.edges.map((e, i) => (e.from === s ? at + time(i, at) : Infinity));
    for (let ch = true; ch;) {
      ch = false;
      for (let u = 0; u < arr.length; u++) if (arr[u]! < Infinity) for (let k = net.states.first[u]!; k < net.states.first[u + 1]!; k++) {
        const w = net.states.head[k]!, st = arr[u]! + net.states.weight[k]! - net.edges[w]!.time, a = st + time(w, st);
        if (a < arr[w]! - 1e-12) { arr[w] = a; ch = true; }
      }
    }
    const want = s === t ? at : Math.min(...net.edges.map((e, i) => (e.to === t ? arr[i]! : Infinity)));
    for (const h of [0, v]) {
      const got = earliestArrival(net, p, s, t, at, h);
      assert.ok(got.arrival === want || Math.abs(got.arrival - want) < 1e-6, `${got.arrival} ${want}`);
    }
  }
});

test('a hierarchy prepared in steps answers like one prepared at once', () => {
  const g = generateCity(5, 10, 9).net.states, whole = new ContractionHierarchy(g), slow = new ContractionHierarchy(g, 60, false);
  let last = -1, steps = 0;
  for (const p of slow.prepare()) { assert.ok(p >= last && p < 1); last = p; steps++; }
  assert.ok(steps > g.n);
  assert.deepEqual([...slow.rank], [...whole.rank]);
  assert.equal(slow.shortcuts, whole.shortcuts);
});

test('isochrone polygons hold reachable corners and exclude far ones', () => {
  const { net } = generateCity(3, 20, 18), mid = Math.floor(net.n / 2), T = 100, poly = isochrone(net, mid, T, 40);
  const { dist } = distances(net.states, net.sources(mid));
  let inn = 0, out = 0;
  for (let v = 0; v < net.n; v++) {
    const d = Math.min(...net.inEdges[v]!.map(e => dist[e]!)), inside = poly.some(p => pointInPolygon(p, net.x[v]!, net.y[v]!) >= 0);
    if (d <= T) { assert.ok(inside); inn++; } else if (d > T + 60 && !inside) out++;
  }
  assert.ok(inn > 20 && out > 25, `${inn} ${out}`);
  assert.ok(reachable(net, mid, 0).lines.every(l => Math.hypot(l[0]![0] - l[1]![0], l[0]![1] - l[1]![1]) < 1e-9));
});

test('map matching recovers noisy drives', () => {
  const { net } = generateCity(11, 18, 16), m = new MapMatcher(net), r = new Rng(5);
  let good = 0, total = 0;
  for (let c = 0; c < 12; c++) {
    const s = r.int(0, net.n - 1), t = r.int(0, net.n - 1), p = dijkstra(net.states, net.sources(s), net.targets(t)).path;
    if (p.length < 8) continue;
    const track: [number, number][] = [], truth: number[] = [];
    for (const e of p) for (const f of [0.1, 0.5, 0.9]) {
      const q = net.edges[e]!;
      track.push([net.x[q.from]! + f * (net.x[q.to]! - net.x[q.from]!) + 8 * r.normal(), net.y[q.from]! + f * (net.y[q.to]! - net.y[q.from]!) + 8 * r.normal()]);
      truth.push(e);
    }
    const res = m.match(track, { sigma: 8 });
    res.points.forEach((q, i) => { total++; if (q && q.edge === truth[i]) good++; });
    for (const route of res.routes) for (let i = 1; i < route.length; i++) {
      const g = net.states, u = route[i - 1]!;
      assert.ok([...g.head.slice(g.first[u], g.first[u + 1])].includes(route[i]!), 'route is drivable');
    }
  }
  assert.ok(total > 200 && good / total > 0.9, `${good}/${total}`);
  assert.deepEqual(m.match([[-1e6, -1e6]]).points, [null]);
});

/** Earliest arrival with at most k rides, by trying every boarding and alighting of every trip. */
function bruteRounds(tt: Timetable, from: number, depart: number, rounds: number): number[][] {
  const walk = (t: number[]): number[] => { const o = [...t]; t.forEach((v, s) => tt.walks[s]!.forEach(([b, w]) => { o[b] = Math.min(o[b]!, v + w); })); return o; };
  let cur = Array.from({ length: tt.stops }, (_, i) => (i === from ? depart : Infinity));
  const out = [(cur = walk(cur))];
  for (let k = 1; k <= rounds; k++) {
    const next = [...cur];
    for (const r of tt.routes) for (const t of r.trips) for (let i = 0; i < r.stops.length; i++) {
      if (cur[r.stops[i]!]! <= t.dep[i]!) for (let j = i + 1; j < r.stops.length; j++) next[r.stops[j]!] = Math.min(next[r.stops[j]!]!, t.arr[j]!);
    }
    out.push((cur = walk(next)));
  }
  return out;
}

/** Dijkstra over arrival events, with no round structure. */
function earliestByEvents(tt: Timetable, from: number, depart: number): Float64Array {
  const best = new Float64Array(tt.stops).fill(Infinity), heap = new MinHeap();
  best[from] = depart;
  heap.push(depart, from);
  while (heap.size) {
    const t = heap.minKey, s = heap.pop();
    if (t > best[s]!) continue;
    const relax = (v: number, a: number): void => { if (a < best[v]!) { best[v] = a; heap.push(a, v); } };
    for (const [b, w] of tt.walks[s]!) relax(b, t + w);
    for (const r of tt.routes) r.stops.forEach((q, i) => {
      if (q !== s) return;
      for (const trip of r.trips) if (trip.dep[i]! >= t) for (let j = i + 1; j < r.stops.length; j++) relax(r.stops[j]!, trip.arr[j]!);
    });
  }
  return best;
}

test('RAPTOR Pareto sets match brute force, and connection scan matches both references', () => {
  const r = new Rng(6);
  let journeys = 0, multi = 0;
  for (let c = 0; c < 250; c++) {
    const stops = r.int(4, 14), lines: Route[] = Array.from({ length: r.int(1, 7) }, (_, l) => {
      const s = r.shuffle(Array.from({ length: stops }, (_, i) => i)).slice(0, r.int(2, Math.min(6, stops)));
      if (r.bool(0.2) && s.length > 2) s.push(s[0]!);
      const trips = Array.from({ length: r.int(1, 6) }, () => {
        let t = r.int(0, 300);
        const arr: number[] = [], dep: number[] = [];
        s.forEach((_, i) => { t += i ? r.int(1, 40) : 0; arr.push(t); t += r.int(0, 5); dep.push(t); });
        return { arr, dep };
      });
      return { stops: s, trips, name: `L${l}` };
    });
    const walks = Array.from({ length: r.int(0, 4) }, () => [r.int(0, stops - 1), r.int(0, stops - 1), r.int(1, 60)] as [number, number, number]).filter(w => w[0] !== w[1]);
    const tt = buildTimetable(stops, lines, walks);
    for (const q of tt.routes) for (let i = 1; i < q.trips.length; i++) q.trips[i]!.arr.forEach((a, k) => assert.ok(a >= q.trips[i - 1]!.arr[k]!));
    for (let k = 0; k < 8; k++) {
      const from = r.int(0, stops - 1), to = r.int(0, stops - 1), at = r.int(0, 200), b = bruteRounds(tt, from, at, 8);
      const want: [number, number][] = [];
      b.forEach((row, rides) => { if (row[to]! < (want.at(-1)?.[1] ?? Infinity)) want.push([rides, row[to]!]); });
      const got = raptor(tt, from, to, at);
      assert.deepEqual(got.map(j => [j.rides, j.arrival]), want, `case ${c}`);
      if (got.length > 1) multi++;
      for (const j of got) {
        journeys++;
        let place = from, time = at, rides = 0;
        for (const l of j.legs) {
          assert.equal(l.from, place); assert.ok(l.depart >= time); place = l.to; time = l.arrive;
          if (l.kind === 'ride') {
            rides++;
            const q = tt.routes[l.route!]!, t = q.trips[l.trip!]!;
            assert.ok(q.stops.some((s, i) => s === l.from && t.dep[i] === l.depart) && q.stops.some((s, i) => s === l.to && t.arr[i] === l.arrive));
          } else assert.ok(tt.walks[l.from]!.some(([v, w]) => v === l.to && w === l.arrive - l.depart));
        }
        assert.equal(place, to); assert.equal(time, j.arrival); assert.equal(rides, j.rides);
      }
      const cs = connectionScan(tt, from, at);
      assert.deepEqual([...cs], [...earliestByEvents(tt, from, at)]);
      assert.equal(cs[to], bruteRounds(tt, from, at, 30).at(-1)![to]);
    }
  }
  assert.ok(journeys > 1000 && multi > 20, `${journeys} ${multi}`);
});

test('generated timetable over the city is consistent', () => {
  const { net } = generateCity(7, 20, 16);
  const t = generateTransit(3, net.x, net.y, 10, (a, b) => { const p = dijkstra(net.states, net.sources(a), net.targets(b)).path; return p.length ? [a, ...p.map(e => net.edges[e]!.to)] : []; });
  assert.ok(t.tt.stops > 30 && t.tt.routes.length >= 16);
  const r = new Rng(8);
  for (let i = 0; i < 30; i++) {
    const a = r.int(0, t.tt.stops - 1), b = r.int(0, t.tt.stops - 1), at = 8 * 3600, j = raptor(t.tt, a, b, at, 12), cs = connectionScan(t.tt, a, at)[b]!;
    assert.equal(j.length ? j.at(-1)!.arrival : Infinity, cs);
  }
});

test('tours: optimal against exact dynamic programming on small instances, bounds always below', () => {
  const r = new Rng(9);
  let hit = 0;
  for (let c = 0; c < 40; c++) {
    const n = r.int(5, 10), p = Array.from({ length: n }, () => [r.next() * 100, r.next() * 100] as const);
    const d = p.map(a => p.map(b => Math.hypot(a[0] - b[0], a[1] - b[1])));
    const full = (1 << n) - 1, dp = Array.from({ length: 1 << n }, () => new Float64Array(n).fill(Infinity));
    dp[1]![0] = 0;
    for (let s = 1; s <= full; s++) for (let u = 0; u < n; u++) if (dp[s]![u]! < Infinity) for (let v = 0; v < n; v++) if (!(s & (1 << v))) dp[s | (1 << v)]![v] = Math.min(dp[s | (1 << v)]![v]!, dp[s]![u]! + d[u]![v]!);
    const opt = Math.min(...Array.from({ length: n - 1 }, (_, i) => dp[full]![i + 1]! + d[i + 1]![0]!));
    const t = solveTsp(d), len = tourLength(d, t), lb = tourLowerBound(d, len);
    assert.deepEqual([...t].sort((a, b) => a - b), Array.from({ length: n }, (_, i) => i));
    assert.ok(len >= opt - 1e-9 && len <= opt * 1.1); assert.ok(lb <= opt + 1e-6 && lb > opt * 0.9, `${lb} ${opt}`);
    if (len < opt + 1e-6) hit++;
    const demand = [0, ...Array.from({ length: n - 1 }, () => r.int(1, 5))], plan = solveVrp(d, demand, 9);
    assert.deepEqual(plan.routes.flat().sort((a, b) => a - b), Array.from({ length: n - 1 }, (_, i) => i + 1));
    for (const q of plan.routes) assert.ok(q.reduce((s, v) => s + demand[v]!, 0) <= 9);
    assert.ok(plan.lowerBound <= plan.cost + 1e-6);
  }
  assert.ok(hit >= 36, String(hit));
  const p = Array.from({ length: 80 }, () => [r.next(), r.next()] as const), d = p.map(a => p.map(b => Math.hypot(a[0] - b[0], a[1] - b[1])));
  const t = solveTsp(d, 100), len = tourLength(d, t);
  assert.ok(len / tourLowerBound(d, len) < 1.06);
  assert.ok(Math.abs(tourLength(d, improveTour(d, t)) - len) < 1e-9);
});
