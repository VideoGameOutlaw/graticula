// Regenerates the geodesy and projection vectors with the independent Python oracle, checks that they match
// the committed file, and prints the largest disagreement with the TypeScript code.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = new URL('../', import.meta.url);
const at = p => new URL(p, root).pathname;
const { Geodesic } = await import(at('dist/src/geodesy/geodesic.js'));
const { Ellipsoid, WGS84 } = await import(at('dist/src/geodesy/ellipsoid.js'));
const { Rhumb } = await import(at('dist/src/geodesy/rhumb.js'));
const { TransverseMercator } = await import(at('dist/src/proj/tmerc.js'));
const { projection } = await import(at('dist/src/proj/registry.js'));

const dir = mkdtempSync(join(tmpdir(), 'graticula-'));
const out = join(dir, 'v.json');
const run = spawnSync(process.env.PYTHON ?? 'python3', [at('oracle/geodesy_oracle.py'), out], { stdio: 'inherit' });
if (run.status !== 0) process.exit(1);
const fresh = JSON.parse(readFileSync(out, 'utf8'));
const kept = JSON.parse(readFileSync(at('oracle/vectors.json'), 'utf8'));
rmSync(dir, { recursive: true });

// Decimal results must be equal; double-precision quadrature may differ in the last digits between C libraries.
for (const k of Object.keys(kept)) {
  kept[k].forEach((row, i) => row.forEach((v, j) => {
    const w = Number(fresh[k][i][j]), u = Number(v);
    if (!(Math.abs(w - u) <= 1e-11 * Math.max(1, Math.abs(u)))) throw new Error(`${k}[${i}][${j}] changed: ${v} -> ${fresh[k][i][j]}`);
  }));
}
console.log('vectors regenerate to the committed values');

const R = Math.PI / 180, wrap = d => ((d + 540) % 360) - 180;
const max = a => a.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
const nm = v => `${(v * 1e9).toFixed(2)} nm`;
const dir0 = fresh.geodesic.map(r => {
  const [a, f, lat, azi, s] = r;
  const p = new Geodesic(new Ellipsoid(a, f)).direct(lat, 0, azi, s);
  return { f, e: Math.hypot((p.lat2 - r[5]) * R * a, wrap(p.lon2 - r[6]) * R * a * Math.cos(p.lat2 * R)) };
});
console.log('geodesic direct, WGS84        ', nm(max(dir0.filter(d => Math.abs(d.f - 1 / 298.257223563) < 1e-9).map(d => d.e))));
console.log('geodesic direct, all ellipsoids', nm(max(dir0.map(d => d.e))));
const rh = new Rhumb(), tm = new TransverseMercator(WGS84), g = new Geodesic();
console.log('rhumb distance                ', nm(max(fresh.rhumb.map(([a, l, b, s]) => rh.inverse(a, 0, b, l).s12 - s))));
const tme = lim => max(fresh.tmerc.filter(r => Math.abs(r[1]) <= lim).map(([la, lo, x, y]) => { const p = tm.forward(0, la, lo); return Math.hypot(p.x - x, p.y - y); }));
console.log('transverse Mercator, 30 deg   ', nm(tme(30)));
console.log('transverse Mercator, 40 deg   ', nm(tme(40)));
for (const id of ['lcc', 'albers']) {
  const p = projection(id, { ellipsoid: WGS84, lat0: 40, lat1: 25, lat2: 55 });
  console.log(`${id.padEnd(30)}`, nm(max(fresh[id].map(([la, lo, x, y]) => { const q = p.forward(lo, la); return Math.hypot(q[0] - x, q[1] - y); }))));
}
console.log('geodesic area                 ', `${max(fresh.area.map(([la, az, s, A]) => g.direct(la, 0, az, s).S12 - A)).toFixed(3)} m2`);
