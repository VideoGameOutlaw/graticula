export class UsageError extends Error { override readonly name = 'UsageError'; }

/** Minimal option parser: --name value, --flag, positional arguments; negative numbers are positional. */
export class Args {
  readonly positional: string[] = [];
  private readonly opts = new Map<string, string>();
  private readonly seen = new Set<string>();

  constructor(argv: readonly string[], flags: readonly string[]) {
    for (let i = 0; i < argv.length; i++) {
      const a = argv[i]!;
      if (a === '-o') { this.opts.set('out', argv[++i] ?? ''); continue; }
      if (!a.startsWith('--')) { this.positional.push(a); continue; }
      const eq = a.indexOf('='), k = a.slice(2, eq < 0 ? undefined : eq);
      if (eq >= 0) this.opts.set(k, a.slice(eq + 1));
      else if (flags.includes(k)) this.opts.set(k, 'true');
      else {
        const v = argv[++i];
        if (v === undefined) throw new UsageError(`--${k} needs a value`);
        this.opts.set(k, v);
      }
    }
  }

  text(k: string, def?: string): string {
    this.seen.add(k);
    const v = this.opts.get(k) ?? def;
    if (v === undefined) throw new UsageError(`--${k} is required`);
    return v;
  }

  has(k: string): boolean { this.seen.add(k); return this.opts.has(k); }
  number(k: string, def?: number): number {
    this.seen.add(k);
    const v = this.opts.get(k);
    if (v === undefined) { if (def === undefined) throw new UsageError(`--${k} is required`); return def; }
    return toNumber(v, `--${k}`);
  }

  pos(i: number, what: string): string {
    const v = this.positional[i];
    if (v === undefined) throw new UsageError(`missing ${what}`);
    return v;
  }

  num(i: number, what: string): number { return toNumber(this.pos(i, what), what); }
  pair(k: string): [number, number] {
    const v = this.text(k).split(',').map(s => toNumber(s, `--${k}`));
    if (v.length !== 2) throw new UsageError(`--${k} needs two numbers separated by a comma`);
    return [v[0]!, v[1]!];
  }

  /** Reject options no command looked at. */
  finish(): void {
    for (const k of this.opts.keys()) if (!this.seen.has(k) && k !== 'out') throw new UsageError(`unknown option --${k}`);
  }
}

function toNumber(s: string, what: string): number {
  const n = Number(s);
  if (s.trim() === '' || !Number.isFinite(n)) throw new UsageError(`${what}: ${s} is not a number`);
  return n;
}
