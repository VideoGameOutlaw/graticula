// Plants one bug at a time in a copy of the compiled code and checks that the named test file fails.
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'graticula-mutants-'));
cpSync(join(root, 'dist'), join(dir, 'dist'), { recursive: true });
cpSync(join(root, 'oracle'), join(dir, 'oracle'), { recursive: true });
writeFileSync(join(dir, 'package.json'), '{"type":"module"}');

const M = [
  ['geodesy/geodesic-series.js', '-9, 64, -128, 2048', '-9, 64, -127, 2048', 'geodesy', 'C1 series coefficient off by one'],
  ['geodesy/geodesic-series.js', '-3003, 15015', '-3002, 15015', 'geodesy', 'area series coefficient off by one'],
  ['geodesy/geodesic.js', 'salp1 *= swapp * lonsign;', 'salp1 *= lonsign;', 'geodesy', 'azimuth sign when the ends are swapped'],
  ['geodesy/geodesic.js', 'if (crossings & 1)', 'if (false)', 'geodesy', 'polygon round a pole ignored'],
  ['geodesy/auxlat.js', '(41 / 180)', '(42 / 180)', 'geodesy', 'Krueger forward coefficient'],
  ['geodesy/auxlat.js', '(37 / 840)', '(36 / 840)', 'geodesy', 'Krueger inverse coefficient'],
  ['proj/tmerc.js', 'gamma += Math.atan2(r.di, r.dr)', 'gamma -= Math.atan2(r.di, r.dr)', 'geodesy', 'convergence sign'],
  ['proj/world.js', '1.340264', '1.340364', 'projection', 'Equal Earth coefficient'],
  ['proj/conic.js', 'const C = m(p1) ** 2 + n * q(p1);', 'const C = m(p1) ** 2 + n * q(p0);', 'geodesy', 'Albers constant'],
  ['proj/clip.js', 'total > 0 ? 90 : -90', 'total > 0 ? -90 : 90', 'projection', 'ring closed over the wrong pole'],
  ['proj/clip.js', 'planar(big) < 0 ? -1 : 0', '0', 'projection', 'inverted rings not recognised'],
  ['geom/predicates.js', 'return sgn((big(ax) - CX) * (big(by) - CY) - (big(ay) - CY) * (big(bx) - CX));', 'return 0;', 'geom', 'exact orientation fallback removed'],
  ['geom/noding.js', 'return c00 === 0;', 'return false;', 'overlay', 'half-open pixel corner dropped'],
  ['geom/noding.js', 'if (hitsPixel(ax, ay, bx, by, vx[v], vy[v]))', 'if ((vx[v] === ax && vy[v] === ay) || (vx[v] === bx && vy[v] === by) || (vx[v] - ax) * (by - ay) === (vy[v] - ay) * (bx - ax) && hitsPixel(ax, ay, bx, by, vx[v], vy[v]))', 'overlay', 'segments not snapped to hot pixels'],
  ['geom/noding.js', 'hits.sort(', 'hits.slice().sort(', 'overlay', 'chain not ordered'],
  ['geom/overlay.js', 'castRays(hs, comp, roots, start, vx, vy);', '', 'overlay', 'nested components not labelled'],
  ['geom/overlay.js', 'k = at.get(v);', 'k = undefined;', 'overlay', 'touching loops not separated'],
  ['geom/cdt.js', 'if (convexOnly && !(this.o(c, d, p) * this.o(c, d, q) < 0))', 'if (false)', 'geom', 'flips without a convexity test'],
  ['geom/rtree.js', 'n.box = empty();\n                for', 'for', 'geom', 'boxes not shrunk after removal'],
  ['geom/cells.js', 'b < 0 ? 0 : n - 1)', 'b < 0 ? n - 1 : 0)', 'geom', 'cell neighbours over the fold'],
  ['formats/protobuf.js', '-2 * v - 1', '-2 * v', 'formats', 'zigzag of negatives'],
  ['formats/archive.js', 'if (rx === 1)', 'if (rx === 0)', 'formats', 'Hilbert tile order'],
  ['formats/gix.js', 'if (e > this.b.length || e - s < 4)', 'if (false)', 'formats', 'bounds check removed'],
  ['terrain/contours.js', '>= level;', '< level;', 'terrain', 'saddles joined the wrong way'],
  ['terrain/hydrology.js', 'filled[j] = filled[i];', 'filled[j] = z[j];', 'terrain', 'pits not filled'],
  ['terrain/visibility.js', '/ (2 * (o.radius', '/ (4 * (o.radius', 'terrain', 'half the curvature'],
  ['network/graph.js', 'cost.get(i * edges.length + j) ?? 0', '0', 'network', 'turn costs and bans ignored'],
  ['network/ch.js', 'dist[b.to] > a.w + b.w', 'dist[b.to] > 2 * (a.w + b.w)', 'network', 'shortcuts missing'],
  ['network/ch.js', 'if (d[a.to] + a.w < key)', 'if (d[a.to] < key)', 'network', 'stalls too eagerly'],
  ['network/crp.js', 'if (!inside && this.cell[v] === c)', 'if (!inside)', 'network', 'boundary arcs dropped'],
  ['network/search.js', 'out * (1 - 1e-12)', 'out * 1.3', 'network', 'inadmissible landmark bound'],
  ['network/transit.js', '(trip < 0 || here <= R.trips[trip].dep[i])', 'trip < 0', 'network', 'earlier trips not caught'],
  ['network/timedep.js', '(s - t[lo])) / (t1 - t[lo])', '(s - t[lo])) / (t1 - t[lo] + 60)', 'network', 'profile slope wrong'],
  ['network/tours.js', 'd[0][b] + pi[b] + 2', '2 * (d[0][b] + pi[b]) + 2', 'network', 'lower bound not a bound'],
  ['render/placement.js', '(o.r + c.r) ** 2', '(o.r - c.r) ** 2', 'render', 'labels may overlap'],
  ['render/placement.js', 'was(a) - was(b) ||', '', 'render', 'no placement memory'],
  ['tiles/tiler.js', "flatMap(i => cut(i, box))", "flatMap(i => i.kind === 'polygon' ? [i] : cut(i, box)).slice(0, 9)", 'render', 'tiles lose features'],
];

let killed = 0;
const alive = [];
for (const [file, find, put, test, why] of M) {
  const path = join(dir, 'dist', 'src', file), src = readFileSync(path, 'utf8');
  if (!src.includes(find)) { console.log(`NOT FOUND  ${file}: ${find}`); process.exitCode = 1; alive.push(why); continue; }
  writeFileSync(path, src.replace(find, () => put));
  const r = spawnSync(process.execPath, ['--test', join(dir, 'dist', 'test', `${test}.test.js`)], { encoding: 'utf8', timeout: 120000 });
  writeFileSync(path, src);
  const dead = r.status !== 0;
  if (dead) killed++; else alive.push(why);
  console.log(`${dead ? 'caught ' : 'MISSED '} ${test.padEnd(11)} ${why}`);
}
rmSync(dir, { recursive: true });
console.log(`${killed} of ${M.length} planted bugs caught`);
if (alive.length) process.exitCode = 1;
