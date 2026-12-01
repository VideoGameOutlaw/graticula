/** Binary min-heap of integer items keyed by float64; duplicates allowed (lazy deletion by the caller). */
export class MinHeap {
  private keys: number[] = [];
  private items: number[] = [];

  get size(): number { return this.items.length; }
  get minKey(): number { return this.keys.length ? this.keys[0]! : Infinity; }
  clear(): void { this.keys.length = 0; this.items.length = 0; }

  push(key: number, item: number): void {
    const { keys, items } = this;
    let i = keys.length;
    keys.push(key); items.push(item);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (keys[p]! <= key) break;
      keys[i] = keys[p]!; items[i] = items[p]!;
      i = p;
    }
    keys[i] = key; items[i] = item;
  }

  /** Remove and return the item with the smallest key, or -1 when empty. */
  pop(): number {
    const { keys, items } = this;
    const n = keys.length;
    if (n === 0) return -1;
    const top = items[0]!;
    const k = keys.pop()!, it = items.pop()!;
    if (n === 1) return top;
    let i = 0;
    for (;;) {
      let c = 2 * i + 1;
      if (c >= n - 1) break;
      if (c + 1 < n - 1 && keys[c + 1]! < keys[c]!) c++;
      if (keys[c]! >= k) break;
      keys[i] = keys[c]!; items[i] = items[c]!;
      i = c;
    }
    keys[i] = k; items[i] = it;
    return top;
  }
}
