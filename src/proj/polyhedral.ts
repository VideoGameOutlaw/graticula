import type { Raw, XY } from './types.js';

type V3 = readonly [number, number, number];
const dot = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: V3): V3 => {
  const n = Math.hypot(a[0], a[1], a[2]);
  return [a[0] / n, a[1] / n, a[2] / n];
};

export interface Face {
  /** Unit vectors of the corners, counter-clockwise from outside, and the face centre. */
  readonly v: readonly [V3, V3, V3];
  readonly centre: V3;
  /** Flat corners, in units where the icosahedron's edge has its natural gnomonic length. */
  readonly flat: readonly [XY, XY, XY];
  readonly inv: readonly number[];
}

/**
 * Icosahedron tilted so that no vertex sits on a pole, unfolded by breadth-first search from face 0 with
 * a layout of our own: each face is hinged on the neighbour nearest the sheet's middle row.
 */
function build(): Face[] {
  const g = (1 + Math.sqrt(5)) / 2;
  const raw: V3[] = [];
  for (const a of [-1, 1]) for (const b of [-g, g]) raw.push([0, a, b], [a, b, 0], [b, 0, a]);
  const t = 0.39, u = 0.21;
  const turn = (p: V3): V3 => {
    const y = p[1] * Math.cos(t) - p[2] * Math.sin(t), z = p[1] * Math.sin(t) + p[2] * Math.cos(t);
    return unit([p[0] * Math.cos(u) - z * Math.sin(u), y, p[0] * Math.sin(u) + z * Math.cos(u)]);
  };
  const V = raw.map(turn), tri: [number, number, number][] = [];
  for (let i = 0; i < 12; i++) for (let j = i + 1; j < 12; j++) for (let k = j + 1; k < 12; k++) {
    if (dot(V[i]!, V[j]!) < 0.4 || dot(V[j]!, V[k]!) < 0.4 || dot(V[i]!, V[k]!) < 0.4) continue;
    tri.push(dot(cross(V[i]!, V[j]!), V[k]!) > 0 ? [i, j, k] : [i, k, j]);
  }
  const centres = tri.map(f => unit([0, 1, 2].map(a => V[f[0]]![a]! + V[f[1]]![a]! + V[f[2]]![a]!) as unknown as V3));
  const start = centres.reduce((b, c, i) => (c[0] - Math.abs(c[2]) * 0.3 > centres[b]![0] - Math.abs(centres[b]![2]) * 0.3 ? i : b), 0);
  // Circumradius of the gnomonic image of a face, and its edge.
  const R = Math.tan(Math.acos(dot(centres[0]!, V[tri[0]![0]]!))), edge = R * Math.sqrt(3);
  const flat: (XY[] | null)[] = tri.map(() => null);
  flat[start] = [0, 1, 2].map(i => [R * Math.cos(Math.PI / 2 + (i * 2 * Math.PI) / 3),
    R * Math.sin(Math.PI / 2 + (i * 2 * Math.PI) / 3)] as XY);
  const placed: { f: number; c: XY }[] = [{ f: start, c: [0, 0] }];
  const centreOf = (q: readonly XY[]): XY => [(q[0]![0] + q[1]![0] + q[2]![0]) / 3, (q[0]![1] + q[1]![1] + q[2]![1]) / 3];
  while (placed.length < tri.length) {
    let best: { f: number; q: XY[]; score: number } | null = null;
    for (const p of placed) {
      const a = tri[p.f]!, fa = flat[p.f]!;
      for (let e = 0; e < 3; e++) {
        const i = a[e]!, j = a[(e + 1) % 3]!;
        const nb = tri.findIndex((f, k) => k !== p.f && f.includes(i) && f.includes(j));
        if (flat[nb]) continue;
        const A = fa[e]!, B = fa[(e + 1) % 3]!, C = fa[(e + 2) % 3]!;
        const D: XY = [A[0] + B[0] - C[0], A[1] + B[1] - C[1]];
        const q = tri[nb]!.map(k => (k === i ? A : k === j ? B : D)) as XY[];
        const c = centreOf(q);
        if (placed.some(o => Math.hypot(o.c[0] - c[0], o.c[1] - c[1]) < edge * 0.3)) continue;
        const score = Math.hypot(c[0] * 0.55, c[1] * 1.6);
        if (!best || score < best.score - 1e-9) best = { f: nb, q, score };
      }
    }
    if (!best) throw new Error('icosahedron layout is blocked');
    flat[best.f] = best.q;
    placed.push({ f: best.f, c: centreOf(best.q) });
  }
  return tri.map((f, k) => {
    const v = f.map(i => V[i]!) as unknown as [V3, V3, V3], q = flat[k]! as [XY, XY, XY];
    // Inverse of the 3x3 matrix with columns v gives barycentric weights of the ray.
    const c0 = cross(v[1], v[2]), c1 = cross(v[2], v[0]), c2 = cross(v[0], v[1]), det = dot(v[0], c0);
    return { v, centre: centres[k]!, flat: q, inv: [...c0, ...c1, ...c2].map(x => x / det) };
  });
}

let cache: Face[] | null = null;
export function icosahedronFaces(): readonly Face[] { return (cache ??= build()); }

function weights(f: Face, v: V3): [number, number, number] {
  const m = f.inv;
  return [
    m[0]! * v[0] + m[1]! * v[1] + m[2]! * v[2],
    m[3]! * v[0] + m[4]! * v[1] + m[5]! * v[2],
    m[6]! * v[0] + m[7]! * v[1] + m[8]! * v[2],
  ];
}

/** Gnomonic projection on an icosahedron, with each face hinged into a flat net. Great circles are straight on a face. */
export function icosahedral(): Raw {
  return {
    property: 'compromise', cut: { kind: 'faces' },
    fwd: (l, p): XY => faceForward(faceOf(l, p), l, p),
    inv: (x, y) => {
      for (const f of icosahedronFaces()) {
        const [A, B, C] = f.flat;
        const d = (B[0] - A[0]) * (C[1] - A[1]) - (C[0] - A[0]) * (B[1] - A[1]);
        const b = ((x - A[0]) * (C[1] - A[1]) - (C[0] - A[0]) * (y - A[1])) / d;
        const c = ((B[0] - A[0]) * (y - A[1]) - (x - A[0]) * (B[1] - A[1])) / d, a = 1 - b - c;
        if (a < -1e-9 || b < -1e-9 || c < -1e-9) continue;
        const v = [0, 1, 2].map(i => a * f.v[0][i]! + b * f.v[1][i]! + c * f.v[2][i]!);
        return [Math.atan2(v[1]!, v[0]!), Math.atan2(v[2]!, Math.hypot(v[0]!, v[1]!))];
      }
      return null;
    },
  };
}

/** Face nearest the point. */
function faceOf(l: number, p: number): Face {
  const v: V3 = [Math.cos(p) * Math.cos(l), Math.cos(p) * Math.sin(l), Math.sin(p)];
  let best: Face | null = null, bd = -2;
  for (const f of icosahedronFaces()) {
    const d = dot(f.centre, v);
    if (d > bd) { bd = d; best = f; }
  }
  return best!;
}

/** Gnomonic image on a chosen face's plane (valid within the face's hemisphere). */
export function faceForward(f: Face, l: number, p: number): XY {
  const w = weights(f, [Math.cos(p) * Math.cos(l), Math.cos(p) * Math.sin(l), Math.sin(p)]);
  const s = w[0] + w[1] + w[2];
  if (s <= 1e-9) return [NaN, NaN];
  return [(w[0] * f.flat[0][0] + w[1] * f.flat[1][0] + w[2] * f.flat[2][0]) / s,
    (w[0] * f.flat[0][1] + w[1] * f.flat[1][1] + w[2] * f.flat[2][1]) / s];
}
