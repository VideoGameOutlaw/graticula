import { Archive } from '../formats/archive.js';
import { toMgrs } from '../geodesy/utm.js';
import { WGS84 } from '../geodesy/ellipsoid.js';
import { TransverseMercator } from '../proj/tmerc.js';
import { Camera } from '../render/camera.js';
import { COUNTRY_STYLE } from '../render/country-style.js';
import { MapRenderer } from '../render/map-renderer.js';
import { button, canvasFor, chartFrame, check, dms, el, fmt, readings, Stage, type View } from './stage.js';

const SIDE = 1_000_000;
/** The sheet is a transverse Mercator square centred on 47 N, 14 E. */
const tm = new TransverseMercator(WGS84, 1), origin = tm.forward(14, 47, 14);
function sheetToLonLat(x: number, y: number): { lon: number; lat: number } {
  return tm.reverse(14, x - SIDE / 2, origin.y + SIDE / 2 - y);
}

interface Town { name: string; x: number; y: number; rank: number; population: number }

export async function countryView(): Promise<View> {
  const [tiles, towns] = await Promise.all([
    fetch('data/country.gta').then(r => { if (!r.ok) throw new Error('tiles did not load'); return r.arrayBuffer(); }),
    fetch('data/towns.json').then(r => r.json() as Promise<Town[]>),
  ]);
  const archive = new Archive(new Uint8Array(tiles));
  const canvas = canvasFor('Map of the synthetic country. Drag or use arrow keys to pan, plus and minus to zoom, bracket keys to turn.');
  const cam = new Camera(SIDE / 2, SIDE / 2, 0.3, 0, 512, 512, SIDE), target = { zoom: 0.3 };
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const info = readings();
  let grid = true, hover: [number, number] | null = null, fitted = false, focus = { x: 0, y: 0 };
  const renderer = new MapRenderer(archive, Number(archive.metadata['maxzoom'] ?? 5), COUNTRY_STYLE, document.createElement('canvas').getContext('2d')!);

  const report = (): void => {
    const p = hover ? cam.unproject(...hover) : ([cam.x, cam.y] as const), q = sheetToLonLat(p[0], p[1]);
    let mgrs = '';
    try { mgrs = toMgrs(q.lat, q.lon, 3); } catch { mgrs = 'off grid'; }
    info.set([
      [hover ? 'Pointer' : 'Centre', `${dms(q.lat, 'N', 'S')} ${dms(q.lon, 'E', 'W')}`], ['MGRS', mgrs],
      ['Zoom', fmt(cam.zoom, 2)], ['Bearing', `${fmt(((((-cam.bearing * 180) / Math.PI) % 360) + 360) % 360)}°`],
      ['Labels set', String(renderer.labelsPlaced)],
    ]);
  };

  const stage = new Stage(canvas, {
    draw(ctx, w, h, dpr) {
      cam.width = w; cam.height = h;
      if (!fitted) { fitted = true; cam.zoom = target.zoom = Math.log2(Math.min(w, h) / 512); }
      let again = false;
      if (Math.abs(target.zoom - cam.zoom) > 0.002) {
        cam.around(focus.x, focus.y, reduced ? target.zoom : cam.zoom + (target.zoom - cam.zoom) * 0.28);
        again = true;
      }
      cam.clamp(-0.6, 10);
      ctx.fillStyle = '#cfe3ea'; ctx.fillRect(0, 0, w, h);
      if (grid) meshGrid(ctx, cam);
      // Labels keep clear of the scale bar and the compass.
      const blockers = [...Array.from({ length: 12 }, (_, i) => ({ x: 24 + i * 14, y: h - 26, r: 18 })), { x: w - 42, y: 46, r: 28 }];
      again = renderer.draw(ctx, cam, dpr, !reduced, blockers) || again;
      scaleBar(ctx, cam, h);
      northArrow(ctx, w, cam.bearing);
      chartFrame(ctx, w, h);
      report();
      return again;
    },
    drag(dx, dy) { cam.pan(dx, dy); },
    zoom(f, x, y) { focus = { x, y }; target.zoom = Math.max(-0.6, Math.min(10, target.zoom + Math.log2(f))); },
    turn(a, x, y) { cam.around(x, y, cam.zoom, cam.bearing + a); },
    hover(x, y) { hover = [x, y]; report(); },
    key(k) {
      if (k === '[' || k === ']') { cam.around(cam.width / 2, cam.height / 2, cam.zoom, cam.bearing + (k === '[' ? -0.15 : 0.15)); return true; }
      return false;
    },
  });
  canvas.addEventListener('pointerleave', () => { hover = null; report(); });

  const go = el('select', { 'aria-label': 'Go to town' }, el('option', { value: '' }, 'Go to a town'));
  towns.forEach((t, i) => go.append(el('option', { value: String(i) }, t.name)));
  go.addEventListener('change', () => {
    const t = towns[Number(go.value)];
    if (!t || go.value === '') return;
    cam.x = t.x; cam.y = t.y; target.zoom = t.rank <= 1 ? 6.4 : 7; focus = { x: cam.width / 2, y: cam.height / 2 };
    stage.redraw();
  });
  const step = (d: number): void => { focus = { x: cam.width / 2, y: cam.height / 2 }; target.zoom = Math.max(-0.6, Math.min(10, target.zoom + d)); stage.redraw(); };
  const side = el('div', {}, el('h2', {}, 'The country'),
    el('p', {}, `An invented island of ${towns.length} towns, read from a ${fmt(tiles.byteLength / 1024)} KB tile archive. Labels are placed on the fly and keep their side while you zoom.`),
    el('div', { class: 'row' }, button('+', () => step(0.8), 'Zoom in'), button('−', () => step(-0.8), 'Zoom out'),
      button('Turn left', () => { cam.bearing -= 0.2; stage.redraw(); }), button('Turn right', () => { cam.bearing += 0.2; stage.redraw(); }),
      button('Whole sheet', () => { fitted = false; cam.x = cam.y = SIDE / 2; cam.bearing = 0; stage.redraw(); })),
    el('p', {}, go), check('Survey grid on the sea, 100 km', true, v => { grid = v; stage.redraw(); }), info.node);
  return { panel: canvas, side, show: () => stage.redraw() };
}

function meshGrid(ctx: CanvasRenderingContext2D, cam: Camera): void {
  ctx.strokeStyle = 'rgba(38,84,102,0.28)'; ctx.lineWidth = 0.8;
  ctx.beginPath();
  for (let i = 0; i <= 10; i++) {
    const k = (i / 10) * SIDE;
    for (const [a, b] of [[cam.project(k, 0), cam.project(k, SIDE)], [cam.project(0, k), cam.project(SIDE, k)]] as const) { ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); }
  }
  ctx.stroke();
}

function scaleBar(ctx: CanvasRenderingContext2D, cam: Camera, h: number): void {
  const want = 110 / cam.scale, p = 10 ** Math.floor(Math.log10(want)), m = [5, 2, 1].find(k => k * p <= want)! * p, w = m * cam.scale;
  const x = 22, y = h - 26;
  ctx.fillStyle = 'rgba(255,250,240,0.88)'; ctx.fillRect(x - 8, y - 18, w + 54, 32);
  for (let i = 0; i < 4; i++) { ctx.fillStyle = i % 2 ? '#fffaf0' : '#17313b'; ctx.fillRect(x + (w * i) / 4, y, w / 4, 5); }
  ctx.strokeStyle = '#17313b'; ctx.lineWidth = 1; ctx.strokeRect(x, y, w, 5);
  ctx.fillStyle = '#17313b'; ctx.font = '12px "Iowan Old Style",Palatino,Georgia,serif'; ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
  ctx.fillText('0', x - 2, y - 4); ctx.fillText(m >= 1000 ? `${m / 1000} km` : `${m} m`, x + w - 8, y - 4);
}

function northArrow(ctx: CanvasRenderingContext2D, w: number, bearing: number): void {
  ctx.save();
  ctx.translate(w - 42, 46); ctx.rotate(bearing);
  ctx.strokeStyle = '#a3195b'; ctx.fillStyle = '#a3195b'; ctx.lineWidth = 1.2;
  ctx.beginPath(); ctx.arc(0, 0, 17, 0, 7); ctx.fillStyle = 'rgba(255,250,240,0.85)'; ctx.fill(); ctx.stroke();
  ctx.beginPath();
  for (let i = 0; i < 16; i++) { const a = (i * Math.PI) / 8, r = i % 4 === 0 ? 11 : 14; ctx.moveTo(r * Math.cos(a), r * Math.sin(a)); ctx.lineTo(17 * Math.cos(a), 17 * Math.sin(a)); }
  ctx.stroke();
  ctx.fillStyle = '#a3195b';
  ctx.beginPath(); ctx.moveTo(0, -25); ctx.lineTo(4.5, 0); ctx.lineTo(-4.5, 0); ctx.closePath(); ctx.fill();
  ctx.beginPath(); ctx.moveTo(0, 13); ctx.lineTo(4.5, 0); ctx.lineTo(-4.5, 0); ctx.closePath(); ctx.fillStyle = '#fffaf0'; ctx.fill(); ctx.stroke();
  ctx.restore();
}
