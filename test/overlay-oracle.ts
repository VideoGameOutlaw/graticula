/** Independent exact overlay area: vertical slab decomposition in rational arithmetic. Shares no code with src. */
export interface Q { n: bigint; d: bigint }
const norm = (n: bigint, d: bigint): Q => {
  if (d < 0n) { n = -n; d = -d; }
  let a = n < 0n ? -n : n, b = d;
  while (b) { const t = a % b; a = b; b = t; }
  return a > 1n ? { n: n / a, d: d / a } : { n, d };
};
const add = (a: Q, b: Q): Q => norm(a.n * b.d + b.n * a.d, a.d * b.d);
const sub = (a: Q, b: Q): Q => norm(a.n * b.d - b.n * a.d, a.d * b.d);
const mul = (a: Q, b: Q): Q => norm(a.n * b.n, a.d * b.d);
const cmp = (a: Q, b: Q): number => {
  const v = a.n * b.d - b.n * a.d;
  return v < 0n ? -1 : v > 0n ? 1 : 0;
};
const q = (n: number): Q => ({ n: BigInt(n), d: 1n });

type P = readonly [number, number];
interface E { ax: number; ay: number; bx: number; by: number; w: number; who: number }

/** Exact areas of union, intersection, difference and xor, as doubles of exact rationals. */
export function oracleAreas(A: readonly (readonly P[])[], B: readonly (readonly P[])[],
  rule: 'evenodd' | 'nonzero'): { union: number; intersection: number; difference: number; xor: number } {
  const es: E[] = [];
  const xs: Q[] = [];
  const load = (rings: readonly (readonly P[])[], who: number): void => {
    for (const r of rings) r.forEach((p, i) => {
      const t = r[(i + 1) % r.length]!;
      xs.push(q(p[0]));
      if (p[0] === t[0]) return;
      es.push(p[0] < t[0] ? { ax: p[0], ay: p[1], bx: t[0], by: t[1], w: 1, who } : { ax: t[0], ay: t[1], bx: p[0], by: p[1], w: -1, who });
    });
  };
  load(A, 0); load(B, 1);
  for (let i = 0; i < es.length; i++) for (let j = i + 1; j < es.length; j++) {
    const e = es[i]!, f = es[j]!;
    const r = [e.bx - e.ax, e.by - e.ay], s = [f.bx - f.ax, f.by - f.ay];
    const den = r[0]! * s[1]! - r[1]! * s[0]!;
    if (den === 0) continue;
    const t = (f.ax - e.ax) * s[1]! - (f.ay - e.ay) * s[0]!;
    const x = norm(BigInt(e.ax) * BigInt(den) + BigInt(t) * BigInt(r[0]!), BigInt(den));
    if (cmp(x, q(Math.max(e.ax, f.ax))) < 0 || cmp(x, q(Math.min(e.bx, f.bx))) > 0) continue;
    xs.push(x);
  }
  xs.sort(cmp);
  const inside = (w: number): boolean => (rule === 'evenodd' ? (w & 1) !== 0 : w !== 0);
  const tot = [q(0), q(0), q(0), q(0)];
  const yAt = (e: E, x: Q): Q => add(q(e.ay), mul(sub(x, q(e.ax)), norm(BigInt(e.by - e.ay), BigInt(e.bx - e.ax))));
  for (let i = 0; i + 1 < xs.length; i++) {
    const l = xs[i]!, r = xs[i + 1]!;
    if (cmp(l, r) === 0) continue;
    const act = es.filter(e => cmp(q(e.ax), l) <= 0 && cmp(q(e.bx), r) >= 0).map(e => ({ e, y0: yAt(e, l), y1: yAt(e, r) }));
    act.sort((a, b) => cmp(add(a.y0, a.y1), add(b.y0, b.y1)));
    let wa = 0, wb = 0;
    for (let k = 0; k + 1 < act.length; k++) {
      const c = act[k]!, n = act[k + 1]!;
      if (c.e.who === 0) wa += c.e.w; else wb += c.e.w;
      const a = inside(wa), b = inside(wb);
      if (!a && !b) continue;
      const h = add(sub(n.y0, c.y0), sub(n.y1, c.y1));
      if (h.n === 0n) continue;
      const ar = mul(h, mul(sub(r, l), { n: 1n, d: 2n }));
      [a || b, a && b, a && !b, a !== b].forEach((on, m) => { if (on) tot[m] = add(tot[m]!, ar); });
    }
  }
  const num = (v: Q): number => Number((v.n * (1n << 60n)) / v.d) / 2 ** 60;
  return { union: num(tot[0]!), intersection: num(tot[1]!), difference: num(tot[2]!), xor: num(tot[3]!) };
}

/** Structural validity of integer polygons; returns a description of the first fault, or null. */
export function validate(mp: readonly (readonly (readonly P[])[])[]): string | null {
  const o = (a: P, b: P, c: P): number => Math.sign((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]));
  const segs: { a: P; b: P; ring: number }[] = [];
  let id = 0;
  for (const poly of mp) {
    for (let k = 0; k < poly.length; k++) {
      const r = poly[k]!;
      if (r.length < 3) return 'short ring';
      const seen = new Set<string>();
      let s = 0;
      r.forEach((p, i) => {
        if (seen.has(p.join())) s = NaN;
        seen.add(p.join());
        const n = r[(i + 1) % r.length]!;
        s += p[0] * n[1] - n[0] * p[1];
        segs.push({ a: p, b: n, ring: id });
      });
      if (Number.isNaN(s)) return 'ring repeats a vertex';
      if (k === 0 ? s <= 0 : s >= 0) return 'wrong orientation';
      id++;
    }
  }
  const between = (a: P, b: P, c: P): boolean => Math.min(a[0], b[0]) <= c[0] && c[0] <= Math.max(a[0], b[0]) &&
    Math.min(a[1], b[1]) <= c[1] && c[1] <= Math.max(a[1], b[1]);
  for (let i = 0; i < segs.length; i++) for (let j = i + 1; j < segs.length; j++) {
    const { a, b } = segs[i]!, { a: c, b: d } = segs[j]!;
    const o1 = o(a, b, c), o2 = o(a, b, d), o3 = o(c, d, a), o4 = o(c, d, b);
    if (o1 * o2 < 0 && o3 * o4 < 0) return 'edges cross';
    if (o1 === 0 && o2 === 0) {
      const pts = [[a, b, c], [a, b, d], [c, d, a], [c, d, b]] as const;
      const shared = pts.filter(([p, q2, r]) => between(p, q2, r) && !(r[0] === p[0] && r[1] === p[1]) && !(r[0] === q2[0] && r[1] === q2[1]));
      if (shared.length || (a.join() === c.join() && b.join() === d.join()) || (a.join() === d.join() && b.join() === c.join())) return 'edges overlap';
    }
  }
  for (const poly of mp) for (const h of poly.slice(1)) {
    // Midpoint of a hole edge must be strictly inside the shell.
    const mx = h[0]![0] + h[1]![0], my = h[0]![1] + h[1]![1];
    if (!pip(poly[0]!, mx / 2, my / 2)) return 'hole outside its shell';
  }
  return null;
}

export function pip(r: readonly P[], x: number, y: number): boolean {
  let c = false;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const [ax, ay] = r[j]!, [bx, by] = r[i]!;
    if (ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) c = !c;
  }
  return c;
}

export function winding(r: readonly P[], x: number, y: number): number {
  let w = 0;
  r.forEach((p, i) => {
    const t = r[(i + 1) % r.length]!;
    if (p[1] > y === t[1] > y) return;
    const cr = (t[0] - p[0]) * (y - p[1]) - (t[1] - p[1]) * (x - p[0]);
    if (t[1] > p[1]) { if (cr > 0) w++; } else if (cr < 0) w--;
  });
  return w;
}

export function exactArea(mp: readonly (readonly (readonly P[])[])[]): number {
  let s = 0n;
  for (const p of mp) for (const r of p) r.forEach((a, i) => {
    const b = r[(i + 1) % r.length]!;
    s += BigInt(a[0]) * BigInt(b[1]) - BigInt(b[0]) * BigInt(a[1]);
  });
  return Number(s) / 2;
}
