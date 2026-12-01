import { Rng } from '../core/rng.js';
import type { MultiPolygon, Pt } from '../geom/types.js';
import { ContractionHierarchy } from '../network/ch.js';
import { CustomisableRoutes } from '../network/crp.js';
import { inBackground } from './background.js';
import { MapMatcher, type MatchResult } from '../network/match.js';
import { astar, dijkstra, Landmarks, type PathResult } from '../network/search.js';
import { generateCity } from '../network/streets.js';
import { generateTransit, raptor, type Journey } from '../network/transit.js';
import { Camera } from '../render/camera.js';
import { button, canvasFor, chartFrame, check, choice, el, fmt, readings, slider, Stage, type View } from './stage.js';

type Engine = 'dijkstra' | 'astar' | 'alt' | 'ch' | 'crp';
const clock = (s: number): string => `${Math.floor(s / 60)} min ${String(Math.round(s % 60)).padStart(2, '0')} s`;
const hhmm = (s: number): string => `${String(Math.floor(s / 3600)).padStart(2, '0')}:${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}`;

/** Gives the page a turn between two pieces of work. */
const pause = (): Promise<void> => new Promise(r => setTimeout(r, 0));

export async function routingView(): Promise<View> {
  const place: [number, number, number] = [7, 42, 30], city = generateCity(...place), { net } = city, g = net.states;
  await pause();
  const canvas = canvasFor('City street map. Click to move the nearer end of the route; drag to pan. Press S or T then arrow keys to walk an end to the next crossing.');
  const speed = net.maxSpeed(), lm = new Landmarks(g, 8);
  await pause();
  const crp = new CustomisableRoutes(g, 400);
  await pause();
  let ch: ContractionHierarchy | null = null;
  const transit = generateTransit(3, net.x, net.y, 14, (a, b) => { const p = dijkstra(g, net.sources(a), net.targets(b)).path; return p.length ? [a, ...p.map(e => net.edges[e]!.to)] : []; });
  const side0 = Math.max(city.width, city.height) * 1.12;
  const cam = new Camera(city.width / 2, city.height / 2, 0, 0, 512, 512, side0);
  const nearest = (x: number, y: number): number => { let b = 0; for (let i = 1; i < net.n; i++) if (Math.hypot(net.x[i]! - x, net.y[i]! - y) < Math.hypot(net.x[b]! - x, net.y[b]! - y)) b = i; return b; };
  let s = nearest(city.width * 0.15, city.height * 0.2), t = nearest(city.width * 0.85, city.height * 0.8), engine: Engine = 'dijkstra';
  let res: PathResult = { cost: 0, path: [], settled: 0 }, shown = 0, minutes = 0, zone: MultiPolygon = [], journey: Journey | null = null, bus = false, keyEnd = '';
  let track: Pt[] = [], match: MatchResult | null = null, matcher: MapMatcher | null = null, fitted = false;
  const info = readings(), reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const pairs = new Set(net.edges.map(e => e.from * net.n + e.to));
  const streets = [0, 1, 2, 3].map(k => {
    const p = new Path2D();
    net.edges.forEach(e => { if (e.kind === k && (e.from < e.to || !pairs.has(e.to * net.n + e.from))) { p.moveTo(net.x[e.from]!, net.y[e.from]!); p.lineTo(net.x[e.to]!, net.y[e.to]!); } });
    return p;
  });
  let asked = '', running = false;
  /** Asks for the reachable area; one request runs at a time and only the latest is kept. */
  const reach = (): void => {
    const want = minutes > 0 ? `${s},${minutes}` : '';
    if (want === asked) return;
    asked = want; zone = [];
    if (want && !running) fetchZone(want);
  };
  const fetchZone = (want: string): void => {
    running = true;
    const again = (): void => { running = false; if (asked && asked !== want) fetchZone(asked); };
    inBackground('reach', { city: place, node: s, seconds: minutes * 60, metres: 55 }).then(z => { if (asked === want) { zone = z; stage.redraw(); } again(); }, again);
  };
  const solve = (): void => {
    const src = net.sources(s), tgt = net.targets(t), t0 = performance.now();
    if (s === t) res = { cost: 0, path: [], settled: 0 };
    else if (engine === 'dijkstra') res = dijkstra(g, src, tgt, true);
    else if (engine === 'astar') res = astar(g, src, tgt, speed, true);
    else if (engine === 'alt') res = lm.query(src, tgt, true);
    else if (engine === 'ch' && ch) res = ch.query(src, tgt);
    else if (engine === 'ch') return;
    else res = crp.query(src, tgt);
    const ms = performance.now() - t0;
    shown = reduced ? 1e9 : 0;
    const rows: [string, string][] = [['Fastest drive', res.path.length ? clock(res.cost) : 'none'], ['Distance', `${fmt(res.path.reduce((a, e) => a + net.edges[e]!.length, 0) / 1000, 2)} km`],
      ['Edges settled', `${fmt(res.settled)} of ${fmt(g.n)}`], ['Query time', `${fmt(ms, 2)} ms`]];
    journey = null;
    if (bus) {
      const stopNear = (n: number): number => transit.stopNodes.reduce((m, v, i) => (Math.hypot(net.x[v]! - net.x[n]!, net.y[v]! - net.y[n]!) < Math.hypot(net.x[transit.stopNodes[m]!]! - net.x[n]!, net.y[transit.stopNodes[m]!]! - net.y[n]!) ? i : m), 0);
      const js = raptor(transit.tt, stopNear(s), stopNear(t), 8 * 3600 + 120);
      journey = js.at(-1) ?? null;
      rows.push(['Choices by bus at 08:02', js.length ? js.map(j => `${j.rides} ${j.rides === 1 ? 'ride' : 'rides'}, ${hhmm(j.arrival)}`).join('; ') : 'none']);
    }
    reach();
    if (match) rows.push(['Track points matched', `${match.points.filter(p => p).length} of ${track.length}`]);
    info.set(rows);
  };
  const world = (ctx: CanvasRenderingContext2D, dpr: number): void => { const o = cam.project(0, 0); ctx.setTransform(dpr * cam.scale, 0, 0, dpr * cam.scale, dpr * o[0], dpr * o[1]); };
  const stage = new Stage(canvas, {
    draw(ctx, w, h, dpr) {
      cam.width = w; cam.height = h;
      if (!fitted) { fitted = true; cam.x = city.width / 2; cam.y = city.height / 2; cam.zoom = Math.log2(Math.min((w - 30) / city.width, (h - 30) / city.height) * side0 / 512); }
      cam.clamp(-2, 6);
      ctx.fillStyle = '#f4ead0'; ctx.fillRect(0, 0, w, h);
      ctx.save(); world(ctx, dpr);
      const k = cam.scale;
      ctx.lineCap = 'round'; ctx.lineJoin = 'round';
      ctx.beginPath(); city.river.forEach((p, i) => (i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])));
      ctx.strokeStyle = '#8fb9c9'; ctx.lineWidth = 130; ctx.stroke(); ctx.strokeStyle = '#cfe3ea'; ctx.lineWidth = 118; ctx.stroke();
      if (zone.length) {
        ctx.beginPath(); for (const p of zone) for (const r of p) { r.forEach((q, i) => (i ? ctx.lineTo(q[0], q[1]) : ctx.moveTo(q[0], q[1]))); ctx.closePath(); }
        ctx.fillStyle = 'rgba(31,90,120,0.2)'; ctx.fill('evenodd'); ctx.strokeStyle = '#1f5a78'; ctx.lineWidth = 1.6 / k; ctx.stroke();
      }
      const base = Math.max(1, k * 9);
      [0.9, 1.2, 2, 2.8].forEach((f, i) => { ctx.strokeStyle = '#8c7d70'; ctx.lineWidth = (base * f * 0.8 + 1.2) / k; ctx.stroke(streets[i]!); });
      [0.9, 1.2, 2, 2.8].forEach((f, i) => { ctx.strokeStyle = ['#fffaf0', '#fff3d6', '#f3d58c', '#e2a06e'][i]!; ctx.lineWidth = (base * f * 0.8) / k; ctx.stroke(streets[i]!); });
      // Frontier: settled edges in the order they were reached.
      const tr = res.trace ?? [];
      const upto = Math.min(tr.length, shown);
      if (upto) {
        for (let b = 0; b < 4; b++) {
          ctx.beginPath();
          for (let i = Math.floor((upto * b) / 4); i < Math.floor((upto * (b + 1)) / 4); i++) { const e = net.edges[tr[i]!]!; ctx.moveTo(net.x[e.from]!, net.y[e.from]!); ctx.lineTo(net.x[e.to]!, net.y[e.to]!); }
          ctx.strokeStyle = ['#7fa8b8', '#5f92a8', '#3f7c97', '#1f5a78'][b]!; ctx.lineWidth = Math.max(1.4, base * 0.9) / k; ctx.stroke();
        }
      }
      const done = upto >= tr.length;
      if (res.path.length && done) {
        ctx.beginPath(); ctx.moveTo(net.x[s]!, net.y[s]!);
        for (const e of res.path) ctx.lineTo(net.x[net.edges[e]!.to]!, net.y[net.edges[e]!.to]!);
        ctx.strokeStyle = '#fffaf0'; ctx.lineWidth = 8 / k; ctx.stroke(); ctx.strokeStyle = '#a3195b'; ctx.lineWidth = 4.5 / k; ctx.stroke();
      }
      if (journey) for (const l of journey.legs) {
        const pts: Pt[] = l.kind === 'walk' ? [l.from, l.to].map(q => at(transit.stopNodes[q]!)) : (() => {
          const R = transit.tt.routes[l.route!]!.stops, a = R.indexOf(l.from), b = R.indexOf(l.to, a);
          return R.slice(a, b + 1).map(q => at(transit.stopNodes[q]!));
        })();
        ctx.beginPath(); pts.forEach((p, i) => (i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])));
        ctx.setLineDash(l.kind === 'walk' ? [2 / k, 6 / k] : []); ctx.strokeStyle = '#2f6b3a'; ctx.lineWidth = 4 / k; ctx.stroke(); ctx.setLineDash([]);
        for (const p of pts) { ctx.beginPath(); ctx.arc(p[0], p[1], 4 / k, 0, 7); ctx.fillStyle = '#fffaf0'; ctx.fill(); ctx.lineWidth = 1.6 / k; ctx.stroke(); }
      }
      if (match) {
        ctx.beginPath(); match.points.forEach((m, i) => { if (m) { ctx.moveTo(track[i]![0], track[i]![1]); ctx.lineTo(m.point[0], m.point[1]); } });
        ctx.strokeStyle = '#7a5a12'; ctx.lineWidth = 1.2 / k; ctx.stroke();
        for (const p of track) { ctx.beginPath(); ctx.arc(p[0], p[1], 3 / k, 0, 7); ctx.fillStyle = '#7a5a12'; ctx.fill(); }
      }
      ctx.restore();
      ([[s, 'S'], [t, 'T']] as const).forEach(([n, l]) => {
        const p = cam.project(net.x[n]!, net.y[n]!);
        ctx.beginPath(); ctx.arc(p[0], p[1], 11, 0, 7); ctx.fillStyle = l === 'S' ? '#17313b' : '#a3195b'; ctx.fill(); ctx.strokeStyle = '#fffaf0'; ctx.lineWidth = 2; ctx.stroke();
        ctx.fillStyle = '#fffaf0'; ctx.font = '700 13px Georgia,serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(l, p[0], p[1] + 0.5);
      });
      chartFrame(ctx, w, h);
      if (!done) { shown += Math.max(18, Math.ceil(tr.length / 70)); return true; }
      return false;
    },
    drag(dx, dy) { cam.pan(dx, dy); },
    zoom(f, x, y) { cam.around(x, y, cam.zoom + Math.log2(f)); },
    tap(x, y) {
      const p = cam.unproject(x, y), n = nearest(p[0], p[1]), d = (v: number): number => Math.hypot(net.x[v]! - p[0], net.y[v]! - p[1]);
      if (d(s) < d(t)) s = n; else t = n;
      solve();
    },
    key(k) {
      if (k === 's' || k === 't' || k === 'S' || k === 'T') { keyEnd = k.toLowerCase(); return true; }
      if (k === 'Escape') { keyEnd = ''; return true; }
      const d: Record<string, Pt> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }, v = d[k];
      if (!keyEnd || !v) return false;
      const cur = keyEnd === 's' ? s : t, next = nearest(net.x[cur]! + v[0] * 110, net.y[cur]! + v[1] * 110);
      if (keyEnd === 's') s = next; else t = next;
      solve();
      return true;
    },
  });
  const at = (n: number): Pt => [net.x[n]!, net.y[n]!];
  const again = (): void => { solve(); stage.redraw(); };
  let preparing = false;
  /** Contracts the graph in slices, so that the page stays responsive for the seconds it takes. */
  const prepareHierarchy = (): void => {
    if (preparing) return;
    preparing = true;
    const h = new ContractionHierarchy(g, 60, false), work = h.prepare();
    let said = '';
    const part = (): void => {
      const t = performance.now();
      let s = work.next();
      while (!s.done && performance.now() - t < 30) s = work.next();
      if (!s.done) {
        const note = `being prepared, ${fmt(10 * Math.floor(10 * s.value))} %`;
        if (engine === 'ch' && note !== said) info.set([['Hierarchy', note]]);
        said = engine === 'ch' ? note : '';
        setTimeout(part, 0);
        return;
      }
      ch = h;
      if (engine === 'ch') again();
    };
    setTimeout(part, 0);
  };
  const drive = (): void => {
    const r = new Rng(Date.now() & 0xffff), p = dijkstra(g, net.sources(s), net.targets(t)).path;
    track = p.flatMap(e => [0.2, 0.7].map(f => { const q = net.edges[e]!; return [net.x[q.from]! + f * (net.x[q.to]! - net.x[q.from]!) + 12 * r.normal(), net.y[q.from]! + f * (net.y[q.to]! - net.y[q.from]!) + 12 * r.normal()] as Pt; }));
    match = (matcher ??= new MapMatcher(net)).match(track, { sigma: 12 });
    again();
  };
  const side = el('div', {}, el('h2', {}, 'Routing'), el('p', {}, `${fmt(net.n)} crossings and ${fmt(net.edges.length)} directed streets with one-ways, turn delays and banned turns. Click the map to move the nearer end.`),
    choice('Method', [['dijkstra', 'Dijkstra'], ['astar', 'A*'], ['alt', 'ALT'], ['ch', 'Hierarchy'], ['crp', 'CRP']] as const, engine, v => {
      engine = v;
      if (v !== 'ch' || ch) { again(); return; }
      info.set([['Hierarchy', 'being prepared']]);
      prepareHierarchy();
    }),
    el('p', { class: 'note' }, 'The first three show the edges they settle, dark for the latest. The last two answer from a prepared index.'),
    slider('Reach from S', 0, 8, 0.5, 0, v => (v ? `${v} min` : 'off'), v => { minutes = v; again(); }),
    el('div', { class: 'row' }, check('Bus journey', false, v => { bus = v; again(); }), button('Match a noisy drive', drive), button('Clear', () => { match = null; track = []; again(); })), info.node);
  solve();
  return { panel: canvas, side, show: () => stage.redraw() };
}
