import { clipLine, clipPolygon, resample, windowOutline, type Window } from '../proj/clip.js';
import { icosahedronFaces, faceForward } from '../proj/polyhedral.js';
import type { Projection, XY } from '../proj/types.js';
import { Rotation, toLonLat, toVector } from '../geom/sphere.js';
import type { Pt, Ring } from '../geom/types.js';
import { clamp, wrapDeg } from '../core/math.js';

/**
 * A piece of a map that can be cut with one rectangle. `frame` takes rotated geographic degrees to the panel's own
 * longitude/latitude (for azimuthal maps the centre becomes the panel's pole) and `toMap` takes those to the plane.
 */
export interface Panel {
  window: Window;
  frame: (lon: number, lat: number) => Pt;
  toMap: (lon: number, lat: number) => XY;
  /** Extra convex outline to clip drawing to, in map units. */
  outline: XY[] | null;
}

const toPole = (lon: number, lat: number): Pt => { const v = toVector(lon, lat); return toLonLat([-v[2], v[1], v[0]]); };
const fromPole = (lon: number, lat: number): Pt => { const v = toVector(lon, lat); return toLonLat([v[2], v[1], -v[0]]); };
const same = (lon: number, lat: number): Pt => [lon, lat];
const HAIR = 1e-7;

/** Cutting rounds to a grid, so points are put back inside the window before they reach a discontinuous map. */
function within(w: Window, f: (lon: number, lat: number) => XY): (lon: number, lat: number) => XY {
  return (lon, lat) => f(clamp(lon, w.lon0 - w.halfWidth, w.lon0 + w.halfWidth), clamp(lat, w.south, w.north));
}

/** Panels of a projection centred on (0, 0), or on its own lat0 when that is fixed. */
export function panelsOf(p: Projection): Panel[] {
  const c = p.cut, fwd = (lon: number, lat: number): XY => p.forward(lon, lat);
  switch (c.kind) {
    case 'rect': {
      const window = { lon0: 0, halfWidth: c.lon ?? 180 - HAIR, south: c.lat0 === -90 ? -90 + HAIR : c.lat0, north: c.lat1 === 90 ? 90 - HAIR : c.lat1 };
      return [{ window, frame: same, toMap: within(window, fwd), outline: null }];
    }
    case 'cap': {
      return [{ window: { lon0: 0, halfWidth: 180, south: 90 - c.radius + 0.01, north: 90 }, frame: toPole, toMap: (a, b) => fwd(...fromPole(a, b)), outline: null }];
    }
    case 'lobes': return c.lobes.map(l => {
      const window = { lon0: (l.west + l.east) / 2, halfWidth: (l.east - l.west) / 2 - 1e-6, south: Math.max(l.south, -90 + HAIR) + (l.south === 0 ? 1e-6 : 0), north: Math.min(l.north, 90 - HAIR) - (l.north === 0 ? 1e-6 : 0) };
      return { window, frame: same, toMap: within(window, fwd), outline: null };
    });
    case 'faces': {
      const a = p.ellipsoid.a;
      return icosahedronFaces().map(f => {
        const [lo, la] = toLonLat(f.centre), rot = new Rotation(lo, la);
        return {
          window: { lon0: 0, halfWidth: 180, south: 90 - 39, north: 90 },
          frame: (x: number, y: number): Pt => toPole(...rot.apply(x, y)),
          toMap: (x: number, y: number): XY => {
            const g = rot.invert(...(fromPole(x, y) as [number, number])), q = faceForward(f, (g[0] * Math.PI) / 180, (g[1] * Math.PI) / 180);
            return [q[0] * a, q[1] * a];
          },
          outline: f.flat.map(q => [q[0] * a, q[1] * a] as XY),
        };
      });
    }
  }
}

/** Panel-frame copy of a path already turned by the view rotation. */
function framed(path: readonly Pt[], panel: Panel): Pt[] { return path.map(q => panel.frame(q[0], q[1])); }

/** True when an unrolled ring lies wholly in the window and goes round no pole, so nothing has to be cut. */
function fits(ring: readonly Pt[], w: Window): Pt[] | null {
  const out: Pt[] = [];
  let x = w.lon0 + wrapDeg(ring[0]![0] - w.lon0), prev = ring[0]![0];
  for (const [lon, lat] of ring) {
    x += wrapDeg(lon - prev);
    prev = lon;
    if (lat <= w.south || lat >= w.north || x <= w.lon0 - w.halfWidth || x >= w.lon0 + w.halfWidth) return null;
    out.push([x, lat]);
  }
  return Math.abs(x + wrapDeg(ring[0]![0] - prev) - out[0]![0]) > 180 ? null : out;
}

/** Could any point of the path fall in the window's latitude band? Cheap rejection for caps. */
function misses(path: readonly Pt[], w: Window): boolean {
  for (const p of path) if (p[1] >= w.south) return false;
  return true;
}

/**
 * Cut, resample and project a region (rings with the interior on the left, small enough steps between vertices).
 * Returns closed outlines for an even-odd fill. `tol` is in map units.
 */
export function panelPolygon(rings: readonly Ring[], panel: Panel, tol: number): XY[][] {
  const fr = rings.map(r => framed(r, panel));
  const direct = fr.map(r => fits(r, panel.window));
  let polys: Pt[][];
  if (direct.every(d => d !== null) && shellFirst(direct)) polys = direct;
  else if (panel.window.north === 90 && fr.every(r => misses(r, panel.window)) && !fr.some(r => circlesPole(r))) polys = reversed(fr) ? clipPolygon(fr, panel.window).flatMap(p => p.map(r => [...r])) : [];
  else polys = clipPolygon(fr, panel.window).flatMap(p => p.map(r => [...r]));
  return polys.map(r => resample(r, panel.toMap, tol, panel.window.north === 90 ? 'cap' : 'linear', true));
}

function circlesPole(r: readonly Pt[]): boolean {
  let t = 0;
  for (let i = 0; i < r.length; i++) t += wrapDeg(r[(i + 1) % r.length]![0] - r[i]![0]);
  return Math.abs(t) > 180;
}

const planar = (r: readonly Pt[]): number => r.reduce((s, p, i) => { const q = r[(i + 1) % r.length]!; return s + p[0] * q[1] - q[0] * p[1]; }, 0);
const reversed = (rs: readonly (readonly Pt[])[]): boolean => {
  const big = rs.map(planar).reduce((m, v) => (Math.abs(v) > Math.abs(m) ? v : m), 0);
  return big < 0;
};
function shellFirst(rs: (Pt[] | null)[]): rs is Pt[][] { return !reversed(rs as Pt[][]); }

export function panelLine(line: readonly Pt[], panel: Panel, tol: number): XY[][] {
  const fr = framed(line, panel);
  if (panel.window.north === 90 && misses(fr, panel.window)) return [];
  return clipLine(fr, panel.window).map(l => resample(l, panel.toMap, tol, panel.window.north === 90 ? 'cap' : 'linear', false));
}

/** Outline of the whole panel. */
export function panelOutline(panel: Panel, tol: number): XY[] {
  if (panel.outline) return panel.outline;
  // A cap's rim runs from -180 to 180 and is already closed.
  if (panel.window.north === 90) return resample(capRim(panel.window), panel.toMap, tol, 'linear', false);
  return resample(windowOutline(panel.window, 5), panel.toMap, tol, 'linear', true);
}

function capRim(w: Window): Pt[] {
  return Array.from({ length: 181 }, (_, i) => [-180 + 2 * i, w.south + 1e-6] as Pt);
}

/** Meridians and parallels as dense lines. */
export function graticule(step: number): Pt[][] {
  const out: Pt[][] = [];
  for (let l = -180; l < 180; l += step) out.push(Array.from({ length: 41 }, (_, i) => [l, -80 + 4 * i] as Pt));
  for (let b = -90 + step; b < 90; b += step) out.push(Array.from({ length: 91 }, (_, i) => [-180 + 4 * i, b] as Pt));
  return out;
}

export interface Fit { scale: number; x: number; y: number }

/** Scale and offset that centre the panels in a box (y up in map units, down on screen). */
export function fitPanels(panels: readonly Panel[], tol: number, width: number, height: number, margin: number): Fit {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of panels) for (const [x, y] of panelOutline(p, tol)) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
  }
  const scale = Math.min((width - 2 * margin) / (x1 - x0), (height - 2 * margin) / (y1 - y0));
  return { scale, x: width / 2 - ((x0 + x1) / 2) * scale, y: height / 2 + ((y0 + y1) / 2) * scale };
}
