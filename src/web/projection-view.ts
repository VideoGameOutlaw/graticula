import { distortion } from '../proj/numeric.js';
import { PROJECTIONS, projection } from '../proj/registry.js';
import { SphereRenderer } from '../render/sphere-renderer.js';
import { Rotation } from '../geom/sphere.js';
import type { Planet } from '../synth/planet.js';
import { button, canvasFor, check, dms, el, fmt, readings, slider, Stage, type View } from './stage.js';

/** Parameters that make every map respond to one draggable centre: the sphere is turned, the aspect stays fixed. */
export function centred(id: string): ReturnType<typeof projection> {
  const conic = ['lcc', 'albers', 'equidistant-conic'].includes(id);
  return projection(id, conic ? { lat0: 35, lat1: 20, lat2: 55 } : id === 'oblique-mercator' ? { lat0: 0, lat1: 60 } : { lat0: 0 });
}

export function projectionView(planet: Planet, coarse: Planet): View {
  const canvas = canvasFor('World map. Drag or use arrow keys to turn the globe under the projection.');
  const centre = { lon: 10, lat: 20, gamma: 0 }, info = readings(), title = el('p', { class: 'caption' });
  let id = 'winkel-tripel', r = new SphereRenderer(centred(id), planet), draft = new SphereRenderer(centred(id), coarse), moving = 0, tissot = true, hover: [number, number] | null = null;
  const report = (): void => {
    const rows: [string, string][] = [['Centre', `${dms(centre.lat, 'N', 'S')} ${dms(centre.lon, 'E', 'W')}`]];
    const at = hover ? r.locate(hover[0], hover[1], centre) : null;
    if (at) {
      const q = new Rotation(centre.lon, centre.lat, centre.gamma).apply(at[0], at[1]), d = distortion(r.projection, q[0], q[1]);
      rows.push(['Pointer', `${dms(at[1], 'N', 'S')} ${dms(at[0], 'E', 'W')}`], ['Area scale', fmt(d.areal, 3)], ['Tissot axes', `${fmt(d.a, 3)} by ${fmt(d.b, 3)}`],
        ['Greatest angular change', `${fmt(d.omega, 2)}°`], ['Convergence', `${fmt(d.convergence, 2)}°`]);
    } else rows.push(['Pointer', 'off the map']);
    info.set(rows);
  };
  const rest = (): void => {
    clearTimeout(moving);
    moving = setTimeout(() => { moving = 0; stage.redraw(); }, 180) as unknown as number;
  };
  const stage = new Stage(canvas, {
    draw(ctx, w, h) {
      // A lighter planet while the map moves, the full one when it rests.
      const q = moving ? draft : r;
      q.draw(ctx, w, h, { centre, graticule: 15, tissot }, w < 500 ? 10 : 22);
      r.fit = q.fit;
      report();
    },
    drag(dx, dy) {
      const k = 180 / (Math.PI * r.projection.ellipsoid.a * r.fit.scale);
      centre.lon = ((centre.lon - dx * k + 540) % 360) - 180;
      centre.lat = Math.max(-90, Math.min(90, centre.lat + dy * k));
      rest();
    },
    hover(x, y) { hover = [x, y]; report(); },
  });
  const gallery = el('div', { class: 'gallery', role: 'group', 'aria-label': 'Projections' });
  const pick = (next: string): void => {
    id = next;
    r = new SphereRenderer(centred(id), planet);
    draft = new SphereRenderer(centred(id), coarse);
    for (const b of gallery.children) b.setAttribute('aria-pressed', String((b as HTMLElement).dataset['id'] === id));
    title.textContent = `${PROJECTIONS.find(p => p.id === id)!.name}: ${r.projection.property}`;
    stage.redraw();
  };
  const jobs: (() => void)[] = [];
  for (const p of PROJECTIONS) {
    const c = el('canvas', { 'aria-hidden': 'true', width: '192', height: '120' });
    const b = el('button', { type: 'button', 'aria-pressed': 'false' }, c, el('span', {}, p.name));
    b.dataset['id'] = p.id;
    b.addEventListener('click', () => pick(p.id));
    gallery.append(b);
    jobs.push(() => {
      const ctx = c.getContext('2d')!;
      ctx.setTransform(2, 0, 0, 2, 0, 0);
      new SphereRenderer(centred(p.id), coarse).draw(ctx, 96, 60, { centre: { lon: 10, lat: ['cap'].includes(centred(p.id).cut.kind) ? 20 : 0, gamma: 0 }, graticule: 30, simple: true }, 3);
    });
  }
  const pump = (): void => { const j = jobs.shift(); if (j) { j(); setTimeout(pump, 0); } };
  const tilt = slider('Turn', -180, 180, 1, 0, v => `${v}°`, v => { centre.gamma = v; rest(); stage.redraw(); });
  const side = el('div', {}, el('h2', {}, 'Projections'), el('p', {}, `${PROJECTIONS.length} projections of an invented planet. Drag the map to move its centre; cutting happens on the sphere, so seas and poles survive any turn.`),
    title, el('div', { class: 'row' }, check('Tissot ellipses', true, v => { tissot = v; stage.redraw(); }), button('Reset centre', () => { centre.lon = 10; centre.lat = 20; stage.redraw(); })),
    tilt, info.node, gallery);
  pick(id);
  let started = false;
  return { panel: canvas, side, show() { stage.redraw(); if (!started) { started = true; setTimeout(pump, 60); } } };
}
