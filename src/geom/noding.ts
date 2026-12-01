/**
 * Snap rounding on an integer grid. Coordinates are integers with magnitude at most 2^24, so every
 * determinant of coordinate differences below is exact in double precision.
 */
export const GRID_LIMIT = 2 ** 24;

export interface Segments {
  /** Endpoint coordinates, four per segment. */
  readonly xy: readonly number[];
  readonly count: number;
}

const roundExact = { calls: 0 };
export { roundExact };

function floorDiv(a: bigint, b: bigint): bigint {
  const q = a / b;
  return a % b !== 0n && (a < 0n) !== (b < 0n) ? q - 1n : q;
}

/** Nearest integer to a + num * d / den, ties upward; exact. */
function roundRatio(a: number, d: number, num: number, den: number): number {
  const v = a + (num * d) / den + 0.5;
  const f = v - Math.floor(v);
  if (f > 1e-6 && f < 1 - 1e-6) return Math.floor(v);
  roundExact.calls++;
  const D = BigInt(den) * 2n;
  return Number(floorDiv(BigInt(a) * D + 2n * BigInt(num) * BigInt(d) + BigInt(den), D));
}

const key = (x: number, y: number): number => (x + 2 ** 25) * 2 ** 26 + (y + 2 ** 25);

/** Uniform grid over segments; cells are visited by walking each segment's extent row by row. */
class SegGrid {
  readonly cell: number;
  private readonly x0: number;
  private readonly y0: number;
  readonly nx: number;
  readonly ny: number;
  readonly cells: number[][];

  constructor(xy: readonly number[], n: number) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, len = 0;
    for (let i = 0; i < n; i++) {
      const o = 4 * i, ax = xy[o]!, ay = xy[o + 1]!, bx = xy[o + 2]!, by = xy[o + 3]!;
      x0 = Math.min(x0, ax, bx); x1 = Math.max(x1, ax, bx); y0 = Math.min(y0, ay, by); y1 = Math.max(y1, ay, by);
      len += Math.abs(bx - ax) + Math.abs(by - ay);
    }
    const w = x1 - x0 + 1, h = y1 - y0 + 1;
    const want = Math.max((len / Math.max(1, n)) * 1.2, Math.sqrt((w * h) / Math.max(1, 2 * n)), w / 2048, h / 2048, 1);
    this.cell = want;
    this.x0 = x0; this.y0 = y0;
    this.nx = Math.floor(w / want) + 1; this.ny = Math.floor(h / want) + 1;
    this.cells = new Array<number[]>(this.nx * this.ny);
    for (let i = 0; i < n; i++) {
      const o = 4 * i;
      this.visit(xy[o]!, xy[o + 1]!, xy[o + 2]!, xy[o + 3]!, 1, c => { (this.cells[c] ??= []).push(i); });
    }
  }

  private col(x: number): number { return Math.max(0, Math.min(this.nx - 1, Math.floor((x - this.x0) / this.cell))); }
  private row(y: number): number { return Math.max(0, Math.min(this.ny - 1, Math.floor((y - this.y0) / this.cell))); }

  /** Cells within `pad` of the segment (a slight superset). */
  visit(ax: number, ay: number, bx: number, by: number, pad: number, f: (c: number) => void): void {
    if (ay > by) { let t = ax; ax = bx; bx = t; t = ay; ay = by; by = t; }
    const r0 = this.row(ay - pad), r1 = this.row(by + pad), dy = by - ay;
    for (let r = r0; r <= r1; r++) {
      let lo = Math.min(ax, bx), hi = Math.max(ax, bx);
      if (dy > 0) {
        const t0 = Math.max(0, Math.min(1, (this.y0 + r * this.cell - pad - ay) / dy));
        const t1 = Math.max(0, Math.min(1, (this.y0 + (r + 1) * this.cell + pad - ay) / dy));
        const xa = ax + t0 * (bx - ax), xb = ax + t1 * (bx - ax);
        lo = Math.min(xa, xb); hi = Math.max(xa, xb);
      }
      const c1 = this.col(hi + pad);
      for (let c = this.col(lo - pad); c <= c1; c++) f(r * this.nx + c);
    }
  }

  cellOf(x: number, y: number): number { return this.row(y) * this.nx + this.col(x); }
}

/** Does the segment meet the half-open unit pixel centred on (px, py)? Exact. */
function hitsPixel(ax: number, ay: number, bx: number, by: number, px: number, py: number): boolean {
  if (Math.max(ax, bx) < px - 0.5 || Math.min(ax, bx) > px + 0.5 || Math.max(ay, by) < py - 0.5 || Math.min(ay, by) > py + 0.5) return false;
  if ((ax === px && ay === py) || (bx === px && by === py)) return true;
  const dx = bx - ax, dy = by - ay;
  // Twice the determinant at the pixel centre; moving to a corner changes it by +/-dx +/-dy.
  const m = 2 * (dx * (py - ay) - dy * (px - ax));
  const c00 = m - dx + dy, c10 = m - dx - dy, c01 = m + dx + dy, c11 = m + dx - dy;
  const lo = Math.min(c00, c10, c01, c11), hi = Math.max(c00, c10, c01, c11);
  if (lo > 0 || hi < 0) return false;
  if (lo < 0 && hi > 0) return true;
  // The segment's line only grazes the pixel. It belongs to the pixel when it contains the lower-left
  // corner or runs along the closed (left or bottom) sides.
  if (dx === 0 || dy === 0) return dx === 0 ? ax === px - 0.5 : ay === py - 0.5;
  return c00 === 0;
}

export interface Noded {
  /** Integer vertex coordinates. */
  readonly vx: number[];
  readonly vy: number[];
  /** For each input segment, the chain of vertex ids it was snapped to. */
  readonly chains: number[][];
}

/** Node all segments against each other and snap them to the grid (Hobby's hot-pixel algorithm). */
export function snapRound(s: Segments): Noded {
  const { xy, count: n } = s;
  const vx: number[] = [], vy: number[] = [], ids = new Map<number, number>();
  const vertex = (x: number, y: number): number => {
    const k = key(x, y);
    let id = ids.get(k);
    if (id === undefined) { id = vx.length; ids.set(k, id); vx.push(x); vy.push(y); }
    return id;
  };
  for (let i = 0; i < 2 * n; i++) vertex(xy[2 * i]!, xy[2 * i + 1]!);
  if (n === 0) return { vx, vy, chains: [] };
  const grid = new SegGrid(xy, n);
  const seen = new Int32Array(n).fill(-1);
  for (let i = 0; i < n; i++) {
    const o = 4 * i, ax = xy[o]!, ay = xy[o + 1]!, bx = xy[o + 2]!, by = xy[o + 3]!;
    const rx = bx - ax, ry = by - ay;
    grid.visit(ax, ay, bx, by, 1, c => {
      for (const j of grid.cells[c] ?? []) {
        if (j <= i || seen[j] === i) continue;
        seen[j] = i;
        const q = 4 * j, cx = xy[q]!, cy = xy[q + 1]!, dx = xy[q + 2]!, dy = xy[q + 3]!;
        if (Math.max(cx, dx) < Math.min(ax, bx) || Math.min(cx, dx) > Math.max(ax, bx) ||
          Math.max(cy, dy) < Math.min(ay, by) || Math.min(cy, dy) > Math.max(ay, by)) continue;
        const sx = dx - cx, sy = dy - cy, den = rx * sy - ry * sx;
        if (den === 0) continue; // Parallel: shared points can only be endpoints, which are hot already.
        const t = (cx - ax) * sy - (cy - ay) * sx, u = (cx - ax) * ry - (cy - ay) * rx;
        if (den > 0 ? t < 0 || t > den || u < 0 || u > den : t > 0 || t < den || u > 0 || u < den) continue;
        if (t === 0 || t === den || u === 0 || u === den) continue; // Meets at an endpoint.
        const sg = den < 0 ? -1 : 1;
        vertex(roundRatio(ax, rx, t * sg, den * sg), roundRatio(ay, ry, t * sg, den * sg));
      }
    });
  }
  // Every vertex is now the centre of a hot pixel. Reroute each segment through the pixels it meets.
  const buckets = new Array<number[]>(grid.nx * grid.ny);
  for (let v = 0; v < vx.length; v++) (buckets[grid.cellOf(vx[v]!, vy[v]!)] ??= []).push(v);
  const chains: number[][] = [];
  const mark = new Int32Array(vx.length).fill(-1);
  for (let i = 0; i < n; i++) {
    const o = 4 * i, ax = xy[o]!, ay = xy[o + 1]!, bx = xy[o + 2]!, by = xy[o + 3]!;
    const rx = bx - ax, ry = by - ay, hits: number[] = [];
    grid.visit(ax, ay, bx, by, 1, c => {
      for (const v of buckets[c] ?? []) {
        if (mark[v] === i) continue;
        mark[v] = i;
        if (hitsPixel(ax, ay, bx, by, vx[v]!, vy[v]!)) hits.push(v);
      }
    });
    hits.sort((p, q) => (vx[p]! - vx[q]!) * rx + (vy[p]! - vy[q]!) * ry ||
      (vy[p]! - vy[q]!) * rx - (vx[p]! - vx[q]!) * ry);
    chains.push(hits);
  }
  return { vx, vy, chains };
}
