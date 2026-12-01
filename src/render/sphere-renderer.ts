import { densify, Rotation, toVector, type V3 } from '../geom/sphere.js';
import type { Pt } from '../geom/types.js';
import { distortion } from '../proj/numeric.js';
import type { Projection, XY } from '../proj/types.js';
import type { Planet } from '../synth/planet.js';
import { fitPanels, graticule, panelLine, panelOutline, panelPolygon, panelsOf, type Fit, type Panel } from './panels.js';

const LAND_TINTS = ['#eedba6', '#e6cf9d', '#d9d3a6', '#efd3ad', '#dfc9a0', '#e9dfba'];

export interface SphereDraw {
  /** Degrees; which point goes to the projection's centre. */
  centre: { lon: number; lat: number; gamma: number };
  graticule?: number; tissot?: boolean;
  lines?: { path: readonly Pt[]; colour: string; width: number; dash?: number[] }[];
  points?: { at: Pt; label: string; colour: string }[];
  fillSea?: string; simple?: boolean;
}

/** Draws the planet through any projection onto a 2-D canvas, with cutting done on the sphere. */
export class SphereRenderer {
  private readonly panels: Panel[];
  fit: Fit = { scale: 1, x: 0, y: 0 };
  private readonly rings: { rings: V3[][]; all: Bounded; colour: number }[];
  private readonly coast: Bounded[];
  private readonly borders: Bounded[];
  private readonly grids = new Map<number, Bounded[]>();

  constructor(readonly projection: Projection, planet: Planet) {
    this.panels = panelsOf(projection);
    this.rings = planet.countries.map(c => { const rings = c.rings.map(r => vectors(densify(r, 4, true))); return { rings, all: bounded(rings.flat()), colour: c.colour }; });
    this.coast = planet.coast.flatMap(l => pieces(vectors(densify(l, 4, false))));
    this.borders = planet.borders.map(l => bounded(vectors(densify(l, 4, false))));
  }

  screen(p: readonly [number, number]): XY { return [this.fit.x + p[0] * this.fit.scale, this.fit.y - p[1] * this.fit.scale]; }

  /** Geographic position under a pixel, or null off the map. */
  locate(px: number, py: number, centre: SphereDraw['centre']): Pt | null {
    const q = this.projection.inverse((px - this.fit.x) / this.fit.scale, (this.fit.y - py) / this.fit.scale);
    if (!q) return null;
    // Reject positions outside the drawn part of the map.
    const f = this.projection.forward(q[0], q[1]);
    if (!Number.isFinite(f[0]) || Math.hypot((f[0] - (px - this.fit.x) / this.fit.scale), (f[1] - (this.fit.y - py) / this.fit.scale)) * this.fit.scale > 2) return null;
    if (!this.panels.some(p => { const a = p.frame(q[0], q[1]); return a[1] >= p.window.south - 0.1 && a[1] <= p.window.north + 0.1; })) return null;
    return new Rotation(centre.lon, centre.lat, centre.gamma).invert(q[0], q[1]);
  }

  place(at: Pt, centre: SphereDraw['centre']): XY | null {
    const r = new Rotation(centre.lon, centre.lat, centre.gamma).apply(at[0], at[1]);
    for (const p of this.panels) {
      const f = p.frame(r[0], r[1]);
      if (f[1] < p.window.south || f[1] > p.window.north) continue;
      const m = this.projection.forward(r[0], r[1]);
      if (Number.isFinite(m[0]) && Number.isFinite(m[1])) return this.screen(m);
    }
    return null;
  }

  private path(ctx: CanvasRenderingContext2D, pts: readonly XY[], close: boolean): void {
    pts.forEach((p, i) => { const s = this.screen(p); if (i) ctx.lineTo(s[0], s[1]); else ctx.moveTo(s[0], s[1]); });
    if (close) ctx.closePath();
  }

  draw(ctx: CanvasRenderingContext2D, width: number, height: number, o: SphereDraw, margin = 12): void {
    const R = this.projection.ellipsoid.a;
    this.fit = fitPanels(this.panels, R * 0.02, width, height, margin);
    const tol = 0.4 / this.fit.scale, rot = new Rotation(o.centre.lon, o.centre.lat, o.centre.gamma);
    const turn = (l: readonly V3[]): Pt[] => l.map(v => rot.turn(v));
    const memo = new Map<readonly V3[], Pt[]>();
    const turned = (v: readonly V3[]): Pt[] => { let t = memo.get(v); if (!t) { t = turn(v); memo.set(v, t); } return t; };
    const step = o.graticule ?? 0;
    if (step && !this.grids.has(step)) this.grids.set(step, graticule(step).flatMap(l => pieces(vectors(l))));
    const grid = this.grids.get(step) ?? [];
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    for (const p of this.panels) {
      ctx.save();
      ctx.beginPath();
      this.path(ctx, panelOutline(p, tol), true);
      ctx.fillStyle = o.fillSea ?? '#cfe3ea';
      ctx.fill();
      if (p.outline) ctx.clip();
      // Caps and faces see only part of the sphere; skip whatever lies wholly outside.
      const away = (b: Bounded): boolean => {
        if (p.window.north !== 90 || b.r > 60) return false;
        const c = rot.turn(b.c);
        return p.frame(c[0], c[1])[1] + b.r < p.window.south;
      };
      for (const c of this.rings) {
        if (away(c.all)) continue;
        ctx.beginPath();
        for (const r of panelPolygon(c.rings.map(turned), p, tol)) this.path(ctx, r, true);
        ctx.fillStyle = LAND_TINTS[c.colour % LAND_TINTS.length]!;
        ctx.fill('evenodd');
      }
      const stroke = (ls: readonly Bounded[], colour: string, w: number, dash: number[] = []): void => {
        ctx.beginPath();
        for (const l of ls) if (!away(l)) for (const s of panelLine(turned(l.v), p, tol)) this.path(ctx, s, false);
        ctx.strokeStyle = colour; ctx.lineWidth = w; ctx.setLineDash(dash);
        ctx.stroke();
        ctx.setLineDash([]);
      };
      if (grid.length) stroke(grid, 'rgba(38,84,102,0.32)', 0.7);
      if (!o.simple) stroke(this.borders, '#a3195b', 0.8, [5, 2, 1, 2]);
      stroke(this.coast, '#37525c', o.simple ? 0.6 : 1.1);
      for (const l of o.lines ?? []) stroke([bounded(vectors(densify(l.path, 2, false)))], l.colour, l.width, l.dash ?? []);
      ctx.restore();
      ctx.beginPath();
      this.path(ctx, panelOutline(p, tol), true);
      ctx.strokeStyle = '#17313b'; ctx.lineWidth = o.simple ? 0.8 : 1.4;
      ctx.stroke();
    }
    if (o.tissot) this.tissot(ctx);
    for (const q of o.points ?? []) {
      const s = this.place(q.at, o.centre);
      if (!s) continue;
      ctx.beginPath(); ctx.arc(s[0], s[1], 5, 0, 7); ctx.fillStyle = '#fffaf0'; ctx.fill();
      ctx.strokeStyle = q.colour; ctx.lineWidth = 2.2; ctx.stroke();
      ctx.beginPath(); ctx.arc(s[0], s[1], 1.2, 0, 7); ctx.fillStyle = q.colour; ctx.fill();
      ctx.font = '600 14px "Iowan Old Style",Palatino,Georgia,serif';
      ctx.lineWidth = 3.5; ctx.strokeStyle = '#fffaf0'; ctx.strokeText(q.label, s[0] + 9, s[1] - 7);
      ctx.fillText(q.label, s[0] + 9, s[1] - 7);
    }
  }

  /** Tissot ellipses on the map's own graticule, drawn from the local Jacobian. */
  private tissot(ctx: CanvasRenderingContext2D): void {
    const R = this.projection.ellipsoid.a, r = R * 0.065;
    for (let lat = -60; lat <= 60; lat += 30) for (let lon = -165; lon < 180; lon += 30) {
      const c = this.projection.forward(lon, lat);
      if (!Number.isFinite(c[0]) || !this.panels.some(p => { const f = p.frame(lon, lat); return f[1] > p.window.south + 1 && f[1] < p.window.north - 1 && Math.abs(f[0] - p.window.lon0) < p.window.halfWidth - 1; })) continue;
      const d = distortion(this.projection, lon, lat);
      if (!Number.isFinite(d.a) || d.a > 12) continue;
      const j = d.jacobian, s = this.screen(c), k = r * this.fit.scale;
      ctx.beginPath();
      for (let i = 0; i <= 40; i++) {
        const t = (i * Math.PI) / 20, e = Math.cos(t) * k, n = Math.sin(t) * k;
        const x = s[0] + j[0] * e + j[1] * n, y = s[1] - j[2] * e - j[3] * n;
        if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y);
      }
      ctx.fillStyle = 'rgba(163,25,91,0.16)'; ctx.fill();
      ctx.strokeStyle = '#a3195b'; ctx.lineWidth = 1; ctx.stroke();
    }
  }
}

/** A path with a covering cap: centre and radius in degrees. */
interface Bounded { v: V3[]; c: V3; r: number }

function bounded(v: V3[]): Bounded {
  let x = 0, y = 0, z = 0;
  for (const p of v) { x += p[0]; y += p[1]; z += p[2]; }
  const l = Math.hypot(x, y, z);
  if (l < 1e-9) return { v, c: [1, 0, 0], r: 180 };
  const c: V3 = [x / l, y / l, z / l];
  let d = 1;
  for (const p of v) d = Math.min(d, p[0] * c[0] + p[1] * c[1] + p[2] * c[2]);
  return { v, c, r: (Math.acos(Math.max(-1, Math.min(1, d))) * 180) / Math.PI + 0.1 };
}

/** Short overlapping runs of a line, each with its own cap. */
function pieces(v: V3[]): Bounded[] {
  const out: Bounded[] = [];
  for (let i = 0; i + 1 < v.length; i += 24) out.push(bounded(v.slice(i, i + 25)));
  return out;
}

const vectors = (l: readonly Pt[]): V3[] => l.map(p => toVector(p[0], p[1]));

/** Great-circle distance in degrees, for picking. */
export function separation(a: Pt, b: Pt): number {
  const u = toVector(...a), v = toVector(...b);
  return (Math.acos(Math.max(-1, Math.min(1, u[0] * v[0] + u[1] * v[1] + u[2] * v[2]))) * 180) / Math.PI;
}
