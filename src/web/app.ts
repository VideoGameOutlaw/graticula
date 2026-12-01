import { inBackground } from './background.js';
import type { Planet } from '../synth/planet.js';
import { countryView } from './country-view.js';
import { coursesView } from './courses-view.js';
import { overlayView } from './overlay-view.js';
import { projectionView } from './projection-view.js';
import { routingView } from './routing-view.js';
import { el, type View } from './stage.js';
import { terrainView } from './terrain-view.js';

const once = (level: number): (() => Promise<Planet>) => { let p: Promise<Planet> | null = null; return () => (p ??= inBackground('planet', { seed: 7, level })); };
const coarse = once(4), planet = once(6);

const SHEETS: readonly { id: string; name: string; make: () => View | Promise<View> }[] = [
  { id: 'country', name: 'Country', make: countryView },
  { id: 'projections', name: 'Projections', make: async () => projectionView(await planet(), await coarse()) },
  { id: 'courses', name: 'Courses', make: async () => coursesView(await planet(), await coarse()) },
  { id: 'overlay', name: 'Overlay', make: overlayView },
  { id: 'routing', name: 'Routing', make: routingView },
  { id: 'terrain', name: 'Terrain', make: terrainView },
];

const tabs = document.querySelector<HTMLElement>('#sheets')!, stageBox = document.querySelector<HTMLElement>('#stage')!, sideBox = document.querySelector<HTMLElement>('#side')!, number = document.querySelector<HTMLElement>('#sheet-no')!;
const made = new Map<string, Promise<View>>();
let current = '';

async function open(id: string, focus = false): Promise<void> {
  const k = Math.max(0, SHEETS.findIndex(s => s.id === id)), s = SHEETS[k]!;
  if (current === s.id) return;
  current = s.id;
  for (const b of tabs.querySelectorAll('button')) {
    const on = b.dataset['id'] === s.id;
    b.setAttribute('aria-selected', String(on));
    b.tabIndex = on ? 0 : -1;
    if (on && focus) b.focus();
  }
  number.textContent = `Sheet ${k + 1} of ${SHEETS.length}`;
  stageBox.setAttribute('aria-labelledby', `tab-${s.id}`);
  document.title = `${s.name} — Graticula`;
  if (!made.has(s.id)) {
    stageBox.replaceChildren(el('p', { class: 'loading', role: 'status' }, 'Drawing the sheet'));
    sideBox.replaceChildren();
    // Let the message paint before the work starts.
    made.set(s.id, new Promise(r => setTimeout(r, 20)).then(() => s.make()));
  }
  try {
    const v = await made.get(s.id)!;
    if (current !== s.id) return;
    stageBox.replaceChildren(v.panel);
    sideBox.replaceChildren(v.side);
    v.show();
  } catch (e) {
    made.delete(s.id);
    if (current === s.id) stageBox.replaceChildren(el('p', { class: 'loading', role: 'alert' }, `This sheet could not be drawn: ${(e as Error).message}`));
  }
}

for (const s of SHEETS) {
  const b = el('button', { type: 'button', role: 'tab', id: `tab-${s.id}`, 'aria-controls': 'stage', 'aria-selected': 'false' }, s.name);
  b.dataset['id'] = s.id;
  b.addEventListener('click', () => { history.replaceState(null, '', `#${s.id}`); void open(s.id); });
  tabs.append(b);
}
tabs.addEventListener('keydown', e => {
  const i = SHEETS.findIndex(s => s.id === current), n = SHEETS.length;
  const j = e.key === 'ArrowRight' ? (i + 1) % n : e.key === 'ArrowLeft' ? (i + n - 1) % n : e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : -1;
  if (j < 0) return;
  e.preventDefault();
  history.replaceState(null, '', `#${SHEETS[j]!.id}`);
  void open(SHEETS[j]!.id, true);
});
window.addEventListener('hashchange', () => void open(location.hash.slice(1)));
void open(location.hash.slice(1) || 'country');
