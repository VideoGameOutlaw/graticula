/** Style expressions are JSON arrays evaluated against a feature's properties and the zoom. */
export interface EvalContext { zoom: number; props: Readonly<Record<string, unknown>> }
export type Result = string | number | boolean | null;
export type Compiled = (c: EvalContext) => Result;

export class StyleError extends Error { override readonly name = 'StyleError'; }

const num = (v: Result): number => {
  if (typeof v === 'number') return v;
  const n = v === null || v === '' ? NaN : Number(v);
  return Number.isNaN(n) ? 0 : n;
};

type Rgba = [number, number, number, number];

/** #rgb, #rrggbb, #rrggbbaa, rgb() and rgba(). */
export function parseColour(s: string): Rgba | null {
  let m = /^#([0-9a-f]{3,8})$/i.exec(s.trim());
  if (m) {
    let h = m[1]!;
    if (h.length === 3 || h.length === 4) h = [...h].map(c => c + c).join('');
    if (h.length !== 6 && h.length !== 8) return null;
    const v = [0, 2, 4, 6].map(i => (i < h.length ? parseInt(h.slice(i, i + 2), 16) : 255));
    return [v[0]!, v[1]!, v[2]!, v[3]! / 255];
  }
  m = /^rgba?\(([^)]+)\)$/i.exec(s.trim());
  if (!m) return null;
  const v = m[1]!.split(',').map(Number);
  return v.length >= 3 && v.every(x => Number.isFinite(x)) ? [v[0]!, v[1]!, v[2]!, v[3] ?? 1] : null;
}

export function formatColour(c: Rgba): string {
  return `rgba(${Math.round(c[0])},${Math.round(c[1])},${Math.round(c[2])},${Math.round(c[3] * 1000) / 1000})`;
}

function mix(a: Result, b: Result, t: number): Result {
  if (typeof a === 'number' && typeof b === 'number') return a + (b - a) * t;
  const ca = typeof a === 'string' ? parseColour(a) : null, cb = typeof b === 'string' ? parseColour(b) : null;
  if (ca && cb) return formatColour(ca.map((v, i) => v + (cb[i]! - v) * t) as Rgba);
  return t < 1 ? a : b;
}

type Arity = [number, number];
const OPS: Record<string, { n: Arity; f: (a: Result[]) => Result }> = {
  '+': { n: [1, 99], f: a => a.reduce<number>((s, v) => s + num(v), 0) },
  '*': { n: [1, 99], f: a => a.reduce<number>((s, v) => s * num(v), 1) },
  '-': { n: [1, 2], f: a => (a.length === 1 ? -num(a[0]!) : num(a[0]!) - num(a[1]!)) },
  '/': { n: [2, 2], f: a => num(a[0]!) / num(a[1]!) },
  '%': { n: [2, 2], f: a => num(a[0]!) % num(a[1]!) },
  '^': { n: [2, 2], f: a => num(a[0]!) ** num(a[1]!) },
  min: { n: [1, 99], f: a => Math.min(...a.map(num)) },
  max: { n: [1, 99], f: a => Math.max(...a.map(num)) },
  sqrt: { n: [1, 1], f: a => Math.sqrt(num(a[0]!)) },
  log10: { n: [1, 1], f: a => Math.log10(num(a[0]!)) },
  round: { n: [1, 1], f: a => Math.round(num(a[0]!)) },
  '==': { n: [2, 2], f: a => a[0] === a[1] },
  '!=': { n: [2, 2], f: a => a[0] !== a[1] },
  '<': { n: [2, 2], f: a => a[0]! < a[1]! },
  '<=': { n: [2, 2], f: a => a[0]! <= a[1]! },
  '>': { n: [2, 2], f: a => a[0]! > a[1]! },
  '>=': { n: [2, 2], f: a => a[0]! >= a[1]! },
  '!': { n: [1, 1], f: a => !a[0] },
  concat: { n: [1, 99], f: a => a.map(v => (v === null ? '' : String(v))).join('') },
  upcase: { n: [1, 1], f: a => String(a[0] ?? '').toUpperCase() },
  'to-number': { n: [1, 1], f: a => num(a[0]!) },
  'to-string': { n: [1, 1], f: a => (a[0] === null ? '' : String(a[0])) },
};

/**
 * Compile an expression. Forms: get, has, zoom, literal, case, match, coalesce, all, any, in,
 * interpolate (linear or exponential), step, plus arithmetic, comparison and string operators.
 */
export function compile(e: unknown): Compiled {
  if (e === null || typeof e === 'string' || typeof e === 'number' || typeof e === 'boolean') return () => e;
  if (!Array.isArray(e) || typeof e[0] !== 'string') throw new StyleError(`not an expression: ${JSON.stringify(e)}`);
  const op = e[0], a = e.slice(1) as unknown[];
  const need = (ok: boolean): void => { if (!ok) throw new StyleError(`wrong arguments for ${op}`); };
  switch (op) {
    case 'get': case 'has': {
      need(a.length === 1 && typeof a[0] === 'string');
      const k = a[0] as string;
      if (op === 'has') return c => Object.hasOwn(c.props, k);
      return c => (Object.hasOwn(c.props, k) ? (c.props[k] as Result) ?? null : null);
    }
    case 'zoom': need(a.length === 0); return c => c.zoom;
    case 'literal': need(a.length === 1 && (a[0] === null || typeof a[0] !== 'object')); return () => a[0] as Result;
    case 'case': {
      need(a.length >= 3 && a.length % 2 === 1);
      const f = a.map(compile);
      return c => {
        for (let i = 0; i + 1 < f.length; i += 2) if (f[i]!(c)) return f[i + 1]!(c);
        return f[f.length - 1]!(c);
      };
    }
    case 'match': {
      need(a.length >= 4 && a.length % 2 === 0);
      const input = compile(a[0]), table = new Map<unknown, Compiled>(), other = compile(a[a.length - 1]);
      for (let i = 1; i + 1 < a.length; i += 2) for (const k of Array.isArray(a[i]) ? (a[i] as unknown[]) : [a[i]]) table.set(k, compile(a[i + 1]));
      return c => (table.get(input(c)) ?? other)(c);
    }
    case 'coalesce': {
      need(a.length >= 1);
      const f = a.map(compile);
      return c => { for (const g of f) { const v = g(c); if (v !== null) return v; } return null; };
    }
    case 'all': { const f = a.map(compile); return c => f.every(g => g(c)); }
    case 'any': { const f = a.map(compile); return c => f.some(g => g(c)); }
    case 'in': {
      need(a.length === 2 && Array.isArray(a[1]));
      const f = compile(a[0]), s = new Set(a[1] as unknown[]);
      return c => s.has(f(c));
    }
    case 'interpolate': {
      const kind = a[0] as unknown[];
      need(Array.isArray(kind) && (kind[0] === 'linear' || (kind[0] === 'exponential' && typeof kind[1] === 'number' && kind[1] > 0)) && a.length >= 4 && a.length % 2 === 0);
      const base = kind[0] === 'linear' ? 1 : (kind[1] as number), input = compile(a[1]), x: number[] = [], y: Compiled[] = [];
      for (let i = 2; i < a.length; i += 2) {
        need(typeof a[i] === 'number' && (x.length === 0 || (a[i] as number) > x[x.length - 1]!));
        x.push(a[i] as number); y.push(compile(a[i + 1]));
      }
      return c => {
        const v = num(input(c));
        if (v <= x[0]!) return y[0]!(c);
        const last = x.length - 1;
        if (v >= x[last]!) return y[last]!(c);
        let k = 0;
        while (v >= x[k + 1]!) k++;
        const d = x[k + 1]! - x[k]!, t = base === 1 ? (v - x[k]!) / d : (base ** (v - x[k]!) - 1) / (base ** d - 1);
        return mix(y[k]!(c), y[k + 1]!(c), t);
      };
    }
    case 'step': {
      need(a.length >= 2 && a.length % 2 === 0);
      const input = compile(a[0]), first = compile(a[1]), x: number[] = [], y: Compiled[] = [];
      for (let i = 2; i < a.length; i += 2) {
        need(typeof a[i] === 'number' && (x.length === 0 || (a[i] as number) > x[x.length - 1]!));
        x.push(a[i] as number); y.push(compile(a[i + 1]));
      }
      return c => {
        const v = num(input(c));
        let r = first;
        for (let i = 0; i < x.length && v >= x[i]!; i++) r = y[i]!;
        return r(c);
      };
    }
    default: {
      const o = Object.hasOwn(OPS, op) ? OPS[op]! : null;
      if (!o) throw new StyleError(`unknown operator ${op}`);
      need(a.length >= o.n[0] && a.length <= o.n[1]);
      const f = a.map(compile);
      return c => o.f(f.map(g => g(c)));
    }
  }
}

export interface LayerStyle {
  id: string; type: 'fill' | 'line' | 'label' | 'line-label'; source: string;
  minzoom?: number; maxzoom?: number; filter?: unknown;
  paint: Record<string, unknown>;
}

export interface CompiledLayer {
  id: string; type: LayerStyle['type']; source: string; minzoom: number; maxzoom: number;
  filter: Compiled; paint: Record<string, Compiled>; dash: readonly number[];
}

const PAINT: Record<LayerStyle['type'], readonly string[]> = {
  fill: ['color', 'opacity', 'outline'],
  line: ['color', 'width', 'opacity', 'casing', 'casing-width', 'dash', 'cap'],
  label: ['text', 'size', 'color', 'halo', 'halo-width', 'priority', 'font', 'marker', 'marker-size', 'marker-color', 'anchor'],
  'line-label': ['text', 'size', 'color', 'halo', 'halo-width', 'priority', 'font', 'spacing'],
};

export function compileStyle(layers: readonly LayerStyle[]): CompiledLayer[] {
  const ids = new Set<string>();
  return layers.map(l => {
    if (ids.has(l.id)) throw new StyleError(`layer id ${l.id} is used twice`);
    ids.add(l.id);
    if (!Object.hasOwn(PAINT, l.type)) throw new StyleError(`${l.id}: unknown layer type ${l.type}`);
    const paint: Record<string, Compiled> = {};
    let dash: readonly number[] = [];
    for (const [k, v] of Object.entries(l.paint)) {
      if (!PAINT[l.type].includes(k)) throw new StyleError(`${l.id}: ${l.type} layers have no "${k}"`);
      if (k === 'dash') {
        if (!Array.isArray(v) || v.some(x => typeof x !== 'number' || x < 0)) throw new StyleError(`${l.id}: dash must be a list of lengths`);
        dash = v as number[];
      } else paint[k] = compile(v);
    }
    return { id: l.id, type: l.type, source: l.source, minzoom: l.minzoom ?? -Infinity, maxzoom: l.maxzoom ?? 99, filter: l.filter === undefined ? () => true : compile(l.filter), paint, dash };
  });
}
