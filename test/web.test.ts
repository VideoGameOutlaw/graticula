import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { FakeElement, installDom } from './support/fakedom.js';
import { countryArchive } from '../src/tiles/country-tiles.js';
import { generateCountry } from '../src/synth/country.js';

/** The sheets are driven through a DOM stand-in and drawn by a software canvas, so their logic is tested without a browser. */
interface Sheet { panel: FakeElement; side: FakeElement; show(): void }
let frames!: (n?: number) => void;
let towns = '';
before(() => {
  const c = generateCountry(31, 120), gta = countryArchive(c);
  towns = JSON.stringify(c.towns.filter(t => t.rank <= 2));
  frames = installDom(null, u => (u.endsWith('.gta') ? gta : new TextEncoder().encode(towns))).frames;
  Object.defineProperty(FakeElement.prototype, 'getBoundingClientRect', { value: () => ({ width: 360, height: 300, left: 0, top: 0 }) });
});

const text = (s: Sheet): string => s.side.find(e => e.tag === 'dl')!.textContent;
const reading = (s: Sheet, k: string): string => {
  const l = s.side.find(e => e.tag === 'dl')!.children as FakeElement[], i = l.findIndex(e => e.tag === 'dt' && e.textContent === k);
  assert.ok(i >= 0, `${k} not in ${text(s)}`);
  return l[i + 1]!.textContent;
};
const click = (s: Sheet, label: string): void => { const b = s.side.all('button').find(e => e.textContent === label); assert.ok(b, label); b.fire('click'); frames(); };
const radio = (s: Sheet, value: string): void => { const i = s.side.all('input').find(e => e.value === value && e.attrs.get('type') === 'radio')!; i.fire('change'); frames(); };
const tap = (s: Sheet, x: number, y: number): void => { s.panel.fire('pointerdown', { clientX: x, clientY: y }); s.panel.fire('pointerup', { clientX: x, clientY: y }); frames(); };
const inked = (s: Sheet): number => { const c = s.panel.canvas(), k = new Set<number>(); for (let i = 0; i < c.px.length; i += 4) k.add((Math.round(c.px[i]!) << 16) | (Math.round(c.px[i + 1]!) << 8) | Math.round(c.px[i + 2]!)); return k.size; };
const check = (s: Sheet): void => {
  assert.equal(s.panel.attrs.get('role'), 'application');
  assert.ok((s.panel.attrs.get('aria-label') ?? '').length > 30);
  assert.equal(s.panel.tabIndex, 0);
  assert.ok(inked(s) > 40, `only ${inked(s)} colours drawn`);
  assert.equal(s.panel.canvas().getContext().depth, 0, 'every save has its restore');
};

test('country sheet draws tiles, zooms about the pointer, pans by keyboard and goes to a town', async () => {
  const s = (await (await import('../src/web/country-view.js')).countryView()) as unknown as Sheet;
  s.show(); frames(); check(s);
  const z0 = Number(reading(s, 'Zoom'));
  s.panel.fire('wheel', { clientX: 100, clientY: 100, deltaY: -400 }); frames();
  assert.ok(Number(reading(s, 'Zoom')) > z0 + 0.5);
  const at = reading(s, 'Centre');
  s.panel.fire('keydown', { key: 'ArrowRight' }); frames();
  assert.notEqual(reading(s, 'Centre'), at);
  s.panel.fire('keydown', { key: '[' }); frames();
  assert.notEqual(reading(s, 'Bearing'), '0°');
  click(s, 'Whole sheet');
  assert.equal(Number(reading(s, 'Zoom')), z0);
  const go = s.side.all('select')[0]!;
  go.value = '0'; go.fire('change'); frames();
  assert.equal(Number(reading(s, 'Zoom')), 6.4);
  assert.match(reading(s, 'MGRS'), /^3[234]T/);
});

test('projection sheet: gallery, dragging moves the centre, distortion is read under the pointer', async () => {
  const { projectionView } = await import('../src/web/projection-view.js'), { generatePlanet } = await import('../src/synth/planet.js');
  const planet = generatePlanet(7, 3), s = projectionView(planet, planet) as unknown as Sheet;
  s.show(); frames(); check(s);
  const gallery = s.side.find(e => e.attrs.get('class') === 'gallery')!;
  assert.ok(gallery.children.length >= 30);
  for (const b of gallery.children as FakeElement[]) {
    b.fire('click'); frames();
    assert.equal((gallery.children as FakeElement[]).filter(q => q.attrs.get('aria-pressed') === 'true').length, 1);
    assert.ok(inked(s) > 8, b.dataset['id']);
  }
  (gallery.children as FakeElement[]).find(b => b.dataset['id'] === 'mollweide')!.fire('click'); frames();
  s.panel.fire('pointermove', { clientX: 180, clientY: 150 });
  assert.ok(Math.abs(Number(reading(s, 'Area scale')) - 1) < 0.001);
  const c = reading(s, 'Centre');
  s.panel.fire('pointerdown', { clientX: 180, clientY: 150 });
  s.panel.fire('pointermove', { clientX: 220, clientY: 150 });
  s.panel.fire('pointerup', { clientX: 220, clientY: 150 });
  frames();
  assert.notEqual(reading(s, 'Centre'), c);
});

test('courses sheet: the geodesic is never longer than the rhumb line', async () => {
  const { coursesView } = await import('../src/web/courses-view.js'), { generatePlanet } = await import('../src/synth/planet.js');
  const planet = generatePlanet(7, 3), s = coursesView(planet, planet) as unknown as Sheet;
  s.show(); frames(); check(s);
  const km = (k: string): number => Number(reading(s, k).replace(/[^\d.]/g, ''));
  for (const b of ['Nearly antipodal', 'Across the pole', 'Same parallel']) { click(s, b); assert.ok(km('Geodesic') <= km('Rhumb line') + 0.002); }
  assert.equal(reading(s, 'Steady course'), '90.00°');
  const a = reading(s, 'Port A');
  s.panel.fire('keydown', { key: 'a' }); s.panel.fire('keydown', { key: 'ArrowUp' });
  assert.notEqual(reading(s, 'Port A'), a);
  radio(s, 'mercator'); check(s);
});

test('overlay sheet keeps its identity while corners cross', async () => {
  const s = (await import('../src/web/overlay-view.js')).overlayView() as unknown as Sheet;
  s.show(); frames(); check(s);
  for (let i = 0; i < 14; i++) {
    s.panel.fire('pointerdown', { clientX: 60 + i * 18, clientY: 100 + (i % 5) * 25 });
    s.panel.fire('pointermove', { clientX: 300 - i * 15, clientY: 180 - (i % 4) * 30 });
    s.panel.fire('pointerup', { clientX: 300 - i * 15, clientY: 180 - (i % 4) * 30 });
    frames(3);
    assert.ok(Math.abs(Number(reading(s, 'A + B − union − intersection'))) < 1);
  }
  for (const m of ['union', 'difference', 'xor', 'intersection']) radio(s, m);
  click(s, 'Touching edges'); click(s, 'New shapes');
  for (const i of s.side.all('input').filter(e => e.attrs.get('type') === 'checkbox')) { i.checked = true; i.fire('change'); frames(); }
  check(s);
});

test('routing sheet: every method gives the same drive, and reach, buses and matching respond', async () => {
  const s = (await (await import('../src/web/routing-view.js')).routingView()) as unknown as Sheet;
  s.show(); frames(); check(s);
  const want = reading(s, 'Fastest drive');
  const drawn = (): boolean => s.side.find(e => e.tag === 'dl')!.textContent.includes('Fastest drive');
  for (const m of ['astar', 'alt', 'ch', 'crp']) { radio(s, m); for (let i = 0; i < 1200 && !drawn(); i++) await new Promise(r => setTimeout(r, 50)); frames(); assert.equal(reading(s, 'Fastest drive'), want, m); }
  tap(s, 40, 40);
  assert.notEqual(reading(s, 'Fastest drive'), want);
  const reach = s.side.all('input').find(e => e.attrs.get('type') === 'range')!;
  reach.value = '3'; reach.fire('input');
  const bus = s.side.all('input').find(e => e.attrs.get('type') === 'checkbox')!;
  bus.checked = true; bus.fire('change'); frames();
  assert.match(reading(s, 'Choices by bus at 08:02'), /ride|none/);
  click(s, 'Match a noisy drive');
  assert.match(reading(s, 'Track points matched'), /^\d+ of \d+$/);
  check(s);
});

test('terrain sheet: watershed, viewshed and sight line', async () => {
  const s = (await import('../src/web/terrain-view.js')).terrainView() as unknown as Sheet;
  s.show();
  for (let i = 0; i < 1200 && !text(s); i++) await new Promise(r => setTimeout(r, 50));
  frames(); check(s);
  assert.ok(Number(reading(s, 'Catchment').split(' ')[0]) > 0, reading(s, 'Catchment'));
  tap(s, 180, 120);
  radio(s, 'view'); assert.match(reading(s, 'Visible'), /%/);
  for (let i = 0; i < 1200 && !text(s).includes('Sight lines'); i++) await new Promise(r => setTimeout(r, 50));
  assert.match(reading(s, 'Visible'), /^[\d.]+ %$/);
  radio(s, 'sight'); tap(s, 120, 200);
  assert.match(reading(s, 'Sight'), /clear|blocked/);
  check(s);
});

test('background jobs: results survive being posted, errors are reported, and the page falls back without workers', async () => {
  const { inBackground, perform } = await import('../src/web/background.js');
  const z = perform('reach', { city: [2, 8, 8], node: 3, seconds: 30, metres: 40 });
  assert.ok(z.length > 0);
  for (const r of [z, perform('terrain', { seed: 3, size: 40, cell: 30, drops: 300 }), perform('planet', { seed: 7, level: 2 })]) assert.deepEqual(structuredClone(r), r);
  assert.deepEqual(await inBackground('reach', { city: [2, 8, 8], node: 3, seconds: 30, metres: 40 }), z);
  // The worker's own message handler, with a stand-in for its global scope.
  const sent: { id: number; value?: unknown; error?: string }[] = [], scope = globalThis as unknown as { postMessage?: unknown; onmessage?: ((e: unknown) => void) | null };
  scope.postMessage = (m: { id: number }) => { sent.push(m); };
  await import('../src/web/worker.js');
  scope.onmessage!({ data: { id: 5, kind: 'reach', args: { city: [2, 8, 8], node: 3, seconds: 30, metres: 40 } } });
  scope.onmessage!({ data: { id: 6, kind: 'nonsense', args: {} } });
  delete scope.postMessage; scope.onmessage = null;
  assert.deepEqual(sent[0], { id: 5, value: z });
  assert.equal(sent[1]!.id, 6); assert.equal(typeof sent[1]!.error, 'string');
});
