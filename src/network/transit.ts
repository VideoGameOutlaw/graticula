import { Rng } from '../core/rng.js';

/** One vehicle run: arrival and departure seconds at each stop of its route. */
export interface Trip { arr: number[]; dep: number[] }
/** Trips of a route are sorted and never overtake one another. */
export interface Route { stops: number[]; trips: Trip[]; name: string }
export interface Timetable {
  stops: number; routes: Route[];
  /** Walking links, closed under composition; seconds. */
  walks: [to: number, seconds: number][][];
}

export interface Leg { kind: 'ride' | 'walk'; from: number; to: number; depart: number; arrive: number; route?: number; trip?: number }
export interface Journey { arrival: number; rides: number; legs: Leg[] }

/** Split one line's trips into overtaking-free routes, and close the walking links. */
export function buildTimetable(stops: number, lines: readonly Route[], walks: readonly [number, number, number][]): Timetable {
  const routes: Route[] = [];
  for (const l of lines) {
    const groups: Trip[][] = [];
    for (const t of [...l.trips].sort((a, b) => a.dep[0]! - b.dep[0]!)) {
      if (t.arr.length !== l.stops.length || t.dep.length !== l.stops.length) throw new RangeError('trip length differs from its route');
      const ok = (p: Trip): boolean => t.arr.every((a, i) => a >= p.arr[i]! && t.dep[i]! >= p.dep[i]!);
      const g = groups.find(q => ok(q[q.length - 1]!));
      if (g) g.push(t); else groups.push([t]);
    }
    for (const g of groups) routes.push({ stops: l.stops, trips: g, name: l.name });
  }
  const d = Array.from({ length: stops }, (_, i) => Array.from({ length: stops }, (_, j) => (i === j ? 0 : Infinity)));
  for (const [a, b, s] of walks) { d[a]![b] = Math.min(d[a]![b]!, s); d[b]![a] = Math.min(d[b]![a]!, s); }
  for (let k = 0; k < stops; k++) for (let i = 0; i < stops; i++) {
    if (d[i]![k] === Infinity) continue;
    for (let j = 0; j < stops; j++) if (d[i]![k]! + d[k]![j]! < d[i]![j]!) d[i]![j] = d[i]![k]! + d[k]![j]!;
  }
  return { stops, routes, walks: d.map((row, i) => row.flatMap((s, j) => (j !== i && s < Infinity ? [[j, s] as [number, number]] : []))) };
}

/** RAPTOR (Delling, Pajor, Werneck 2012): all Pareto-optimal journeys in arrival time and number of rides. */
export function raptor(tt: Timetable, from: number, to: number, depart: number, maxRides = 8): Journey[] {
  type Label = { t: number; leg: Leg | null };
  const rounds: Label[][] = [];
  const blank = (): Label[] => Array.from({ length: tt.stops }, () => ({ t: Infinity, leg: null }));
  const best = new Float64Array(tt.stops).fill(Infinity);
  const serving: [number, number][][] = Array.from({ length: tt.stops }, () => []);
  tt.routes.forEach((r, i) => r.stops.forEach((s, k) => serving[s]!.push([i, k])));
  let cur = blank();
  cur[from] = { t: depart, leg: null };
  best[from] = depart;
  let marked = new Set([from]);
  for (const [b, w] of tt.walks[from]!) {
    cur[b] = { t: depart + w, leg: { kind: 'walk', from, to: b, depart, arrive: depart + w } };
    best[b] = depart + w; marked.add(b);
  }
  rounds.push(cur);
  const out: Journey[] = [];
  let record = Infinity;
  if (best[to]! < Infinity) { record = best[to]!; out.push({ arrival: record, rides: 0, legs: cur[to]!.leg ? [cur[to]!.leg!] : [] }); }
  // Kept per round: the ride that reached each stop, before walking on.
  const rideLabels: Label[][] = [blank()];
  for (let k = 1; k <= maxRides && marked.size; k++) {
    const prev = rounds[k - 1]!, ride = blank();
    const queue = new Map<number, number>();
    for (const s of marked) for (const [r, i] of serving[s]!) queue.set(r, Math.min(queue.get(r) ?? Infinity, i));
    const hit = new Set<number>();
    for (const [r, start] of queue) {
      const R = tt.routes[r]!;
      let trip = -1, board = -1;
      for (let i = start; i < R.stops.length; i++) {
        const s = R.stops[i]!;
        if (trip >= 0) {
          const a = R.trips[trip]!.arr[i]!;
          if (a < Math.min(best[s]!, best[to]!)) {
            ride[s] = { t: a, leg: { kind: 'ride', from: R.stops[board]!, to: s, depart: R.trips[trip]!.dep[board]!, arrive: a, route: r, trip } };
            best[s] = a; hit.add(s);
          }
        }
        // Catch the earliest trip that leaves after we got here.
        const here = prev[s]!.t;
        if (here < Infinity && (trip < 0 || here <= R.trips[trip]!.dep[i]!)) {
          let lo = 0, hi = trip < 0 ? R.trips.length : trip;
          while (lo < hi) { const m = (lo + hi) >> 1; if (R.trips[m]!.dep[i]! >= here) hi = m; else lo = m + 1; }
          if (lo < R.trips.length && lo !== trip) { trip = lo; board = i; }
        }
      }
    }
    const now = blank(), next = new Set(hit);
    for (const s of hit) now[s] = ride[s]!;
    for (const s of hit) for (const [b, w] of tt.walks[s]!) {
      const t = ride[s]!.t + w;
      if (t < now[b]!.t && t < Math.min(best[b]!, best[to]! + (b === to ? 0 : 1e-9))) {
        now[b] = { t, leg: { kind: 'walk', from: s, to: b, depart: ride[s]!.t, arrive: t } };
        best[b] = t; next.add(b);
      }
    }
    rounds.push(now); rideLabels.push(ride);
    if (now[to]!.t < record) {
      record = now[to]!.t;
      const legs: Leg[] = [];
      let s = to, j = k, L: Label = now[to]!;
      while (L.leg) {
        legs.push(L.leg);
        s = L.leg.from;
        if (L.leg.kind === 'walk') L = j > 0 ? rideLabels[j]![s]! : { t: depart, leg: null };
        else { j--; L = rounds[j]![s]!; }
      }
      out.push({ arrival: record, rides: k, legs: legs.reverse() });
    }
    marked = next;
  }
  return out;
}

/** Connection scan (Dibbelt et al. 2013): earliest arrival at every stop. */
export function connectionScan(tt: Timetable, from: number, depart: number): Float64Array {
  const conns: { dep: number; arr: number; a: number; b: number; trip: number; seq: number }[] = [];
  let id = 0;
  for (const r of tt.routes) for (const t of r.trips) {
    for (let i = 0; i + 1 < r.stops.length; i++) conns.push({ dep: t.dep[i]!, arr: t.arr[i + 1]!, a: r.stops[i]!, b: r.stops[i + 1]!, trip: id, seq: i });
    id++;
  }
  conns.sort((p, q) => p.dep - q.dep || p.arr - q.arr || p.trip - q.trip || p.seq - q.seq);
  const best = new Float64Array(tt.stops).fill(Infinity), onboard = new Uint8Array(id);
  best[from] = depart;
  for (const [b, w] of tt.walks[from]!) best[b] = depart + w;
  for (const c of conns) {
    if (!onboard[c.trip] && best[c.a]! > c.dep) continue;
    onboard[c.trip] = 1;
    if (c.arr < best[c.b]!) {
      best[c.b] = c.arr;
      for (const [b, w] of tt.walks[c.b]!) if (c.arr + w < best[b]!) best[b] = c.arr + w;
    }
  }
  return best;
}

export interface TransitCity { tt: Timetable; stopNodes: number[]; names: string[] }

/** Bus lines over a street network: each line follows a fastest street route between far-apart nodes. */
export function generateTransit(seed: number, x: readonly number[], y: readonly number[], lines: number,
  route: (a: number, b: number) => number[]): TransitCity {
  const r = new Rng(seed), stopOf = new Map<number, number>(), stopNodes: number[] = [];
  const stop = (n: number): number => {
    let s = stopOf.get(n);
    if (s === undefined) {
      // Reuse a stop within 90 m.
      const near = stopNodes.findIndex(m => Math.hypot(x[m]! - x[n]!, y[m]! - y[n]!) < 90);
      s = near >= 0 ? near : stopNodes.push(n) - 1;
      stopOf.set(n, s);
    }
    return s;
  };
  const defs: Route[] = [];
  for (let l = 0; l < lines; l++) {
    let a = 0, b = 0;
    for (let tries = 0; tries < 12; tries++) {
      const p = r.int(0, x.length - 1), q = r.int(0, x.length - 1);
      if (Math.hypot(x[p]! - x[q]!, y[p]! - y[q]!) > Math.hypot(x[a]! - x[b]!, y[a]! - y[b]!)) { a = p; b = q; }
    }
    const path = route(a, b), stops: number[] = [];
    for (let i = 0; i < path.length; i += 4) { const s = stop(path[i]!); if (!stops.includes(s)) stops.push(s); }
    if (stops.length < 3) continue;
    for (const dir of [stops, [...stops].reverse()]) {
      const hop = dir.map((s, i) => (i ? Math.round(Math.hypot(x[stopNodes[s]!]! - x[stopNodes[dir[i - 1]!]!]!, y[stopNodes[s]!]! - y[stopNodes[dir[i - 1]!]!]!) / 7) + 20 : 0));
      const head = r.pick([480, 600, 900]), trips: Trip[] = [];
      for (let t = 6 * 3600 + r.int(0, head); t < 22 * 3600; t += head) {
        const arr: number[] = [], dep: number[] = [];
        let at = t;
        dir.forEach((_, i) => { at += hop[i]!; arr.push(at); at += i ? 15 : 0; dep.push(at); });
        trips.push({ arr, dep });
      }
      defs.push({ stops: dir, trips, name: `Line ${l + 1}` });
    }
  }
  const walks: [number, number, number][] = [];
  stopNodes.forEach((m, i) => stopNodes.forEach((n, j) => {
    const d = Math.hypot(x[m]! - x[n]!, y[m]! - y[n]!);
    if (j > i && d < 260) walks.push([i, j, Math.round(d / 1.2)]);
  }));
  return { tt: buildTimetable(stopNodes.length, defs, walks), stopNodes, names: stopNodes.map((_, i) => `Stop ${i + 1}`) };
}
