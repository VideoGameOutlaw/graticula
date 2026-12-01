import type { Pt } from '../geom/types.js';

/** View of a square world: zoom 0 shows the whole side in 512 CSS pixels; bearing turns the map clockwise. */
export class Camera {
  constructor(public x: number, public y: number, public zoom: number, public bearing = 0,
    public width = 512, public height = 512, readonly side = 1) {}

  /** Pixels per world unit. */
  get scale(): number { return (512 / this.side) * 2 ** this.zoom; }

  project(x: number, y: number): Pt {
    const s = this.scale, c = Math.cos(this.bearing), k = Math.sin(this.bearing), dx = (x - this.x) * s, dy = (y - this.y) * s;
    return [this.width / 2 + c * dx - k * dy, this.height / 2 + k * dx + c * dy];
  }

  unproject(px: number, py: number): Pt {
    const s = this.scale, c = Math.cos(this.bearing), k = Math.sin(this.bearing), dx = px - this.width / 2, dy = py - this.height / 2;
    return [this.x + (c * dx + k * dy) / s, this.y + (-k * dx + c * dy) / s];
  }

  /** Change zoom and bearing while the world point under (px, py) stays put. */
  around(px: number, py: number, zoom: number, bearing = this.bearing): void {
    const w = this.unproject(px, py);
    this.zoom = zoom; this.bearing = bearing;
    const n = this.unproject(px, py);
    this.x += w[0] - n[0]; this.y += w[1] - n[1];
  }

  pan(dx: number, dy: number): void {
    const a = this.unproject(this.width / 2 - dx, this.height / 2 - dy);
    this.x = a[0]; this.y = a[1];
  }

  clamp(minZoom: number, maxZoom: number): void {
    this.zoom = Math.max(minZoom, Math.min(maxZoom, this.zoom));
    this.x = Math.max(0, Math.min(this.side, this.x)); this.y = Math.max(0, Math.min(this.side, this.y));
  }

  /** Tiles at level z that touch the view, nearest the centre first. */
  tiles(z: number): { x: number; y: number }[] {
    const n = 2 ** z, t = this.side / n;
    const cs = [[0, 0], [this.width, 0], [this.width, this.height], [0, this.height]].map(([x, y]) => this.unproject(x!, y!));
    const xs = cs.map(c => c[0]), ys = cs.map(c => c[1]), out: { x: number; y: number }[] = [];
    const lim = (v: number): number => Math.max(0, Math.min(n - 1, Math.floor(v / t)));
    for (let x = lim(Math.min(...xs)); x <= lim(Math.max(...xs)); x++) for (let y = lim(Math.min(...ys)); y <= lim(Math.max(...ys)); y++) {
      out.push({ x, y });
    }
    const d = (q: { x: number; y: number }): number => Math.hypot((q.x + 0.5) * t - this.x, (q.y + 0.5) * t - this.y);
    return out.sort((p, q) => d(p) - d(q));
  }
}
