import { Geodesic } from '../geodesy/geodesic.js';
import { Rhumb } from '../geodesy/rhumb.js';
import { SphereRenderer, separation } from '../render/sphere-renderer.js';
import { Rotation } from '../geom/sphere.js';
import type { Pt } from '../geom/types.js';
import type { Planet } from '../synth/planet.js';
import { centred } from './projection-view.js';
import { button, canvasFor, choice, dms, el, fmt, readings, Stage, type View } from './stage.js';

export function coursesView(planet: Planet, coarse: Planet): View {
  const canvas = canvasFor('World map with two ports. Drag a port to move it; press A or B then arrow keys to move it by keyboard.');
  const g = new Geodesic(), rh = new Rhumb(), info = readings();
  const ports: [Pt, Pt] = [[-70, 38], [112, 46]], centre = { lon: 20, lat: 35, gamma: 0 };
  let id = 'orthographic', r = new SphereRenderer(centred(id), planet), draft = new SphereRenderer(centred(id), coarse), moving = 0, held = -1, keyPort = -1;
  let geo: Pt[] = [], loxo: Pt[] = [];
  const update = (): void => {
    const [a, b] = ports, l = g.inverseLine(a[1], a[0], b[1], b[0]);
    geo = l.line.sample(l.length, 200);
    loxo = rh.sample(a[1], a[0], b[1], b[0], 200);
    const inv = g.inverse(a[1], a[0], b[1], b[0]), q = rh.inverse(a[1], a[0], b[1], b[0]);
    const mid = l.line.position(l.length / 2), top = geo.reduce((m, p) => (Math.abs(p[1]) > Math.abs(m[1]) ? p : m));
    info.set([
      ['Port A', `${dms(a[1], 'N', 'S')} ${dms(a[0], 'E', 'W')}`], ['Port B', `${dms(b[1], 'N', 'S')} ${dms(b[0], 'E', 'W')}`],
      ['Geodesic', `${fmt(inv.s12 / 1000, 3)} km`], ['Leaves on', `${fmt((inv.azi1 + 360) % 360, 2)}°`], ['Arrives on', `${fmt((inv.azi2 + 360) % 360, 2)}°`],
      ['Midpoint', `${dms(mid.lat2, 'N', 'S')} ${dms(mid.lon2, 'E', 'W')}`], ['Highest latitude', dms(top[1], 'N', 'S')],
      ['Rhumb line', `${fmt(q.s12 / 1000, 3)} km`], ['Steady course', `${fmt((q.azi12 + 360) % 360, 2)}°`], ['Rhumb is longer by', `${fmt(inv.s12 > 0 ? (q.s12 / inv.s12 - 1) * 100 : 0, 2)} %`],
      ['Newton steps', String(inv.iterations)],
    ]);
  };
  const rest = (): void => {
    clearTimeout(moving);
    moving = setTimeout(() => { moving = 0; stage.redraw(); }, 180) as unknown as number;
  };
  const stage = new Stage(canvas, {
    draw(ctx, w, h) {
      const q = moving ? draft : r;
      q.draw(ctx, w, h, {
        centre, graticule: 15, lines: [{ path: loxo, colour: '#1f5a78', width: 2.4, dash: [8, 5] }, { path: geo, colour: '#a3195b', width: 3 }],
        points: [{ at: ports[0], label: 'A', colour: '#a3195b' }, { at: ports[1], label: 'B', colour: '#a3195b' }],
      }, w < 500 ? 10 : 22);
      r.fit = q.fit;
    },
    press(x, y) {
      held = ports.findIndex(p => { const s = r.place(p, centre); return s !== null && Math.hypot(s[0] - x, s[1] - y) < 22; });
      return held >= 0;
    },
    move(x, y) { const q = r.locate(x, y, centre); if (q && held >= 0) { ports[held as 0 | 1] = q; update(); rest(); } },
    release() { held = -1; },
    tap(x, y) {
      // Move the nearer port to the tapped place.
      const q = r.locate(x, y, centre);
      if (!q) return;
      ports[separation(q, ports[0]) <= separation(q, ports[1]) ? 0 : 1] = q;
      update();
    },
    drag(dx, dy) {
      const k = 180 / (Math.PI * r.projection.ellipsoid.a * r.fit.scale);
      centre.lon = ((centre.lon - dx * k + 540) % 360) - 180; centre.lat = Math.max(-90, Math.min(90, centre.lat + dy * k));
      rest();
    },
    key(k, shift) {
      if (k === 'a' || k === 'A') { keyPort = 0; return true; }
      if (k === 'b' || k === 'B') { keyPort = 1; return true; }
      if (k === 'Escape') { keyPort = -1; return true; }
      const d: Record<string, Pt> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] };
      if (keyPort < 0 || !d[k]) return false;
      const p = ports[keyPort as 0 | 1], s = shift ? 5 : 1;
      ports[keyPort as 0 | 1] = [((p[0] + d[k]![0] * s + 540) % 360) - 180, Math.max(-89, Math.min(89, p[1] + d[k]![1] * s))];
      update();
      return true;
    },
  });
  const maps: readonly (readonly [string, string])[] = [['orthographic', 'Globe'], ['mercator', 'Mercator'], ['gnomonic', 'Gnomonic'], ['azimuthal-equidistant', 'Azimuthal'], ['winkel-tripel', 'Winkel tripel'], ['icosahedral', 'Icosahedral']];
  const near = (a: Pt, b: Pt): void => { ports[0] = a; ports[1] = b; const m = new Rotation(0, 0).apply((a[0] + b[0]) / 2, 0); centre.lon = m[0]; update(); stage.redraw(); };
  const side = el('div', {}, el('h2', {}, 'Courses'), el('p', {}, 'The shortest path (solid magenta) against the line of constant bearing (dashed blue), both on the WGS84 ellipsoid. Drag a port, or click to move the nearer one.'),
    choice('Map', maps, id, v => { id = v; r = new SphereRenderer(centred(id), planet); draft = new SphereRenderer(centred(id), coarse); stage.redraw(); }), info.node,
    el('div', { class: 'row' }, button('Nearly antipodal', () => near([0, 0], [179.7, 0.5])), button('Across the pole', () => near([-100, 60], [70, 65])), button('Same parallel', () => near([-70, 45], [60, 45]))));
  update();
  return { panel: canvas, side, show: () => stage.redraw() };
}
