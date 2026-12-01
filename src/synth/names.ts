import { Rng } from '../core/rng.js';

const ONSET = ['b', 'br', 'd', 'dr', 'f', 'g', 'gr', 'h', 'k', 'l', 'm', 'n', 'p', 'r', 's', 'st', 't', 'th', 'v', 'w', 'sk', 'kv', 'fl'];
const VOWEL = ['a', 'e', 'i', 'o', 'u', 'a', 'e', 'o', 'ei', 'au', 'ia'];
const CODA = ['', '', 'n', 'r', 'l', 's', 'nd', 'rn', 'm', 'st', 'lt', 'k'];
const TOWN = ['mouth', 'ford', 'wick', 'stead', 'holm', 'by', 'ton', 'haven', 'bridge', 'mere', 'thorpe', ''];

function stem(r: Rng, syllables: number): string {
  let s = '';
  for (let i = 0; i < syllables; i++) s += r.pick(ONSET) + r.pick(VOWEL) + (i === syllables - 1 ? r.pick(CODA) : r.bool(0.3) ? r.pick(['n', 'r', 'l']) : '');
  return s[0]!.toUpperCase() + s.slice(1);
}

/** Invented place names, never repeated by one generator. */
export class Names {
  private readonly used = new Set<string>();
  private readonly r: Rng;
  constructor(seed: number) { this.r = new Rng(seed); }

  private fresh(f: () => string): string {
    for (;;) {
      const s = f();
      if (s.length <= 11 && s.length >= 4 && !/[^aeiou]{4}|[aeiou]{3}|(.)\1\1/i.test(s) && !this.used.has(s)) { this.used.add(s); return s; }
    }
  }

  town(): string { return this.fresh(() => stem(this.r, this.r.int(1, 2)) + this.r.pick(TOWN)); }
  country(): string { return this.fresh(() => stem(this.r, 2) + this.r.pick(['ia', 'land', 'mark', 'ar', 'is'])); }
  river(): string { return this.fresh(() => stem(this.r, this.r.int(1, 2))); }
  region(): string { return this.fresh(() => stem(this.r, 2) + this.r.pick(['shire', 'mark', 'fell', 'vale', 'moor'])); }
}
