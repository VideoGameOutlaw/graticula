// Assembles the static site: compiled modules, page, style sheet, and the country's tiles, generated here.
import { cpSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const at = (...p) => join(root, ...p);
rmSync(at('site'), { recursive: true, force: true });
mkdirSync(at('site', 'data'), { recursive: true });

// Follow imports from the entry point so that only modules the page uses are copied.
const used = new Set();
const visit = file => {
  if (used.has(file)) return;
  used.add(file);
  for (const m of readFileSync(file, 'utf8').matchAll(/(?:from|import)\s*'(\.[^']+)'/g)) visit(join(file, '..', m[1]));
};
visit(at('dist', 'src', 'web', 'app.js'));
const page = [...used];
visit(at('dist', 'src', 'web', 'worker.js'));
for (const f of used) {
  const to = at('site', 'js', relative(at('dist', 'src'), f));
  mkdirSync(join(to, '..'), { recursive: true });
  cpSync(f, to);
}
const preload = page.sort().map(f => `<link rel="modulepreload" href="js/${relative(at('dist', 'src'), f).replaceAll('\\', '/')}">`).join('\n');
writeFileSync(at('site', 'index.html'), readFileSync(at('web', 'index.html'), 'utf8').replace('<!--modulepreload-->', preload));
cpSync(at('web', 'style.css'), at('site', 'style.css'));

const { generateCountry } = await import(at('dist', 'src', 'synth', 'country.js'));
const { countryArchive } = await import(at('dist', 'src', 'tiles', 'country-tiles.js'));
const t = performance.now();
const country = generateCountry(31);
const gta = countryArchive(country);
writeFileSync(at('site', 'data', 'country.gta'), gta);
const towns = country.towns.filter(x => x.rank <= 3).map(x => ({ ...x, x: Math.round(x.x), y: Math.round(x.y) }));
writeFileSync(at('site', 'data', 'towns.json'), JSON.stringify(towns));
writeFileSync(at('site', '.nojekyll'), '');

const size = d => readdirSync(d, { withFileTypes: true }).reduce((s, e) => s + (e.isDirectory() ? size(join(d, e.name)) : statSync(join(d, e.name)).size), 0);
console.log(`country generated and tiled in ${Math.round(performance.now() - t)} ms; ${used.size} modules; site ${(size(at('site')) / 1024).toFixed(0)} KB, tiles ${(gta.length / 1024).toFixed(0)} KB`);
