// Draws every sheet off-screen: node dist/test/shots.js OUTDIR [WIDTHxHEIGHT]. Needs a built site for the tiles.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { FakeElement, installDom } from './support/fakedom.js';
import { Font } from './support/ttf.js';

const fonts = [process.env['FONT'] ?? '', '/System/Library/Fonts/Supplemental/Georgia.ttf', '/usr/share/fonts/truetype/dejavu/DejaVuSerif.ttf'];
const file = fonts.find(f => f && existsSync(f)), font = file ? new Font(readFileSync(file)) : null;
const [outDir = 'shots', size = '960x640', only = ''] = process.argv.slice(2), [W, H] = size.split('x').map(Number) as [number, number];
const { frames } = installDom(font, u => readFileSync(new URL(`../../site/${u}`, import.meta.url)));
mkdirSync(outDir, { recursive: true });

const { generatePlanet } = await import('../src/synth/planet.js');
const planet = generatePlanet(7, 6);
const views: Record<string, () => Promise<unknown>> = {
  country: async () => (await import('../src/web/country-view.js')).countryView(),
  projections: async () => (await import('../src/web/projection-view.js')).projectionView(planet, generatePlanet(7, 4)),
  courses: async () => (await import('../src/web/courses-view.js')).coursesView(planet, generatePlanet(7, 4)),
  overlay: async () => (await import('../src/web/overlay-view.js')).overlayView(),
  routing: async () => (await import('../src/web/routing-view.js')).routingView(),
  terrain: async () => (await import('../src/web/terrain-view.js')).terrainView(),
};
// Elements are measured when a Stage is built, so the default box is set first.
Object.defineProperty(FakeElement.prototype, 'getBoundingClientRect', { value: () => ({ width: W, height: H, left: 0, top: 0 }) });
for (const [name, make] of Object.entries(views)) {
  if (only && !only.split(',').includes(name)) continue;
  const v = (await make()) as { panel: FakeElement; side: FakeElement; show(): void };
  v.show();
  await new Promise(r => setTimeout(r, 60));
  frames(60);
  if (name === 'country') {
    const save = (s: string): void => writeFileSync(`${outDir}/${name}${s}.png`, v.panel.canvas().png());
    save('');
    for (let i = 0; i < 3; i++) v.panel.fire('wheel', { clientX: W * 0.8, clientY: H * 0.62, deltaY: -300 });
    frames(60); save('-zoom');
    const go = v.side.all('select')[0]!;
    go.value = '0'; go.fire('change'); frames(60); save('-city');
  } else writeFileSync(`${outDir}/${name}.png`, v.panel.canvas().png());
  console.log(name, v.side.find(e => e.tag === 'dl')?.textContent ?? '');
}
