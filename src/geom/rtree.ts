export interface Rect { x0: number; y0: number; x1: number; y1: number }

interface Node { box: Rect; leaf: boolean; kids: Node[]; item: number }

const M = 9, MIN = 4;
const empty = (): Rect => ({ x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity });
const grow = (a: Rect, b: Rect): void => {
  if (b.x0 < a.x0) a.x0 = b.x0;
  if (b.y0 < a.y0) a.y0 = b.y0;
  if (b.x1 > a.x1) a.x1 = b.x1;
  if (b.y1 > a.y1) a.y1 = b.y1;
};
const hits = (a: Rect, b: Rect): boolean => a.x0 <= b.x1 && a.x1 >= b.x0 && a.y0 <= b.y1 && a.y1 >= b.y0;
const area = (a: Rect): number => (a.x1 - a.x0) * (a.y1 - a.y0);
const enlarged = (a: Rect, b: Rect): number =>
  (Math.max(a.x1, b.x1) - Math.min(a.x0, b.x0)) * (Math.max(a.y1, b.y1) - Math.min(a.y0, b.y0));
const entry = (box: Rect, item: number): Node => ({ box, leaf: false, kids: [], item });

/** R-tree over integer ids: sort-tile-recursive bulk loading, dynamic insert and remove, box and nearest queries. */
export class RTree {
  private root: Node = { box: empty(), leaf: true, kids: [], item: -1 };
  private height = 1;
  size = 0;

  static bulk(boxes: readonly Rect[]): RTree {
    const t = new RTree();
    let level = boxes.map((b, i) => entry({ ...b }, i));
    t.size = level.length;
    if (!level.length) return t;
    let leaf = true;
    t.height = 0;
    do {
      const groups = Math.ceil(level.length / M), s = Math.ceil(Math.sqrt(groups));
      level.sort((a, b) => a.box.x0 + a.box.x1 - b.box.x0 - b.box.x1);
      const next: Node[] = [];
      const per = Math.ceil(level.length / s);
      for (let i = 0; i < level.length; i += per) {
        const col = level.slice(i, i + per).sort((a, b) => a.box.y0 + a.box.y1 - b.box.y0 - b.box.y1);
        // Spread evenly so that no node is underfull.
        const parts = Math.ceil(col.length / M);
        for (let p = 0; p < parts; p++) {
          const kids = col.slice(Math.floor((p * col.length) / parts), Math.floor(((p + 1) * col.length) / parts));
          const n: Node = { box: empty(), leaf, kids, item: -1 };
          for (const k of kids) grow(n.box, k.box);
          next.push(n);
        }
      }
      level = next;
      leaf = false;
      t.height++;
    } while (level.length > 1);
    t.root = level[0]!;
    return t;
  }

  search(q: Rect): number[] {
    const out: number[] = [], st = [this.root];
    while (st.length) {
      const n = st.pop()!;
      if (n.kids.length && !hits(n.box, q)) continue;
      for (const k of n.kids) {
        if (!hits(k.box, q)) continue;
        if (n.leaf) out.push(k.item); else st.push(k);
      }
    }
    return out;
  }

  /** The k items whose boxes are nearest to the point, nearest first. */
  nearest(x: number, y: number, k: number): number[] {
    const d = (b: Rect): number => {
      const dx = Math.max(b.x0 - x, 0, x - b.x1), dy = Math.max(b.y0 - y, 0, y - b.y1);
      return dx * dx + dy * dy;
    };
    const heap: { d: number; n: Node; item: boolean }[] = [];
    const push = (e: { d: number; n: Node; item: boolean }): void => {
      let i = heap.push(e) - 1;
      while (i > 0 && heap[(i - 1) >> 1]!.d > e.d) { heap[i] = heap[(i - 1) >> 1]!; i = (i - 1) >> 1; }
      heap[i] = e;
    };
    const out: number[] = [];
    push({ d: 0, n: this.root, item: false });
    while (heap.length && out.length < k) {
      const top = heap[0]!, e = heap.pop()!;
      if (heap.length) {
        let i = 0;
        for (;;) {
          let c = 2 * i + 1;
          if (c >= heap.length) break;
          if (c + 1 < heap.length && heap[c + 1]!.d < heap[c]!.d) c++;
          if (heap[c]!.d >= e.d) break;
          heap[i] = heap[c]!; i = c;
        }
        heap[i] = e;
      }
      if (top.item) out.push(top.n.item);
      else for (const c of top.n.kids) push({ d: d(c.box), n: c, item: top.n.leaf });
    }
    return out;
  }

  insert(box: Rect, item: number): void {
    this.insertAt(entry({ ...box }, item), 1);
    this.size++;
  }

  /** Put a node so that its parent sits `level` steps above the items (1 = leaf). */
  private insertAt(e: Node, level: number): void {
    const path: Node[] = [];
    let n = this.root;
    for (let h = this.height; ; h--) {
      path.push(n);
      if (h <= level) break;
      let best = n.kids[0]!, be = Infinity, ba = Infinity;
      for (const k of n.kids) {
        const a = area(k.box), g = enlarged(k.box, e.box) - a;
        if (g < be || (g === be && a < ba)) { best = k; be = g; ba = a; }
      }
      n = best;
    }
    n.kids.push(e);
    for (const p of path) grow(p.box, e.box);
    for (let i = path.length - 1; i >= 0 && path[i]!.kids.length > M; i--) {
      const sib = this.split(path[i]!);
      if (i > 0) path[i - 1]!.kids.push(sib);
      else {
        const r: Node = { box: empty(), leaf: false, kids: [path[0]!, sib], item: -1 };
        for (const k of r.kids) grow(r.box, k.box);
        this.root = r;
        this.height++;
      }
    }
  }

  /** R*-style split: the axis with the smallest total margin, then the cut with least overlap. */
  private split(n: Node): Node {
    const kids = n.kids;
    const cuts = (sorted: Node[]): { at: number; margin: number; overlap: number; area: number }[] => {
      const res = [];
      for (let at = MIN; at <= sorted.length - MIN; at++) {
        const a = empty(), b = empty();
        sorted.forEach((k, i) => grow(i < at ? a : b, k.box));
        const ox = Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0)), oy = Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0));
        res.push({ at, margin: a.x1 - a.x0 + a.y1 - a.y0 + b.x1 - b.x0 + b.y1 - b.y0, overlap: ox * oy, area: area(a) + area(b) });
      }
      return res;
    };
    const byX = [...kids].sort((a, b) => a.box.x0 - b.box.x0 || a.box.x1 - b.box.x1);
    const byY = [...kids].sort((a, b) => a.box.y0 - b.box.y0 || a.box.y1 - b.box.y1);
    const cx = cuts(byX), cy = cuts(byY);
    const sum = (c: { margin: number }[]): number => c.reduce((s, k) => s + k.margin, 0);
    const [sorted, cs] = sum(cx) <= sum(cy) ? [byX, cx] : [byY, cy];
    const best = cs.reduce((p, q) => (q.overlap < p.overlap || (q.overlap === p.overlap && q.area < p.area) ? q : p));
    const sib: Node = { box: empty(), leaf: n.leaf, kids: sorted.slice(best.at), item: -1 };
    n.kids = sorted.slice(0, best.at);
    n.box = empty();
    for (const k of n.kids) grow(n.box, k.box);
    for (const k of sib.kids) grow(sib.box, k.box);
    return sib;
  }

  /** Remove one item by its box and id; false when it is not there. */
  remove(box: Rect, item: number): boolean {
    const path: Node[] = [];
    const find = (n: Node): boolean => {
      path.push(n);
      if (n.leaf) {
        const i = n.kids.findIndex(k => k.item === item);
        if (i >= 0) { n.kids.splice(i, 1); return true; }
      } else {
        for (const k of n.kids) {
          if (k.box.x0 <= box.x0 && k.box.y0 <= box.y0 && k.box.x1 >= box.x1 && k.box.y1 >= box.y1 && find(k)) return true;
        }
      }
      path.pop();
      return false;
    };
    if (!find(this.root)) return false;
    this.size--;
    const orphans: { n: Node; level: number }[] = [];
    for (let i = path.length - 1; i >= 0; i--) {
      const n = path[i]!;
      if (i > 0 && n.kids.length < MIN) {
        const p = path[i - 1]!;
        p.kids.splice(p.kids.indexOf(n), 1);
        for (const k of n.kids) orphans.push({ n: k, level: this.height - i });
      } else {
        n.box = empty();
        for (const k of n.kids) grow(n.box, k.box);
      }
    }
    for (const o of orphans.sort((a, b) => b.level - a.level)) this.insertAt(o.n, o.level);
    while (!this.root.leaf && this.root.kids.length === 1) { this.root = this.root.kids[0]!; this.height--; }
    if (!this.root.leaf && this.root.kids.length === 0) { this.root = { box: empty(), leaf: true, kids: [], item: -1 }; this.height = 1; }
    return true;
  }

  /** Structural check used by the tests. */
  check(): void {
    const walk = (n: Node, h: number): void => {
      if (n.leaf !== (h === 1)) throw new Error('leaves at different depths');
      if (n !== this.root && n.kids.length > M) throw new Error('overfull node');
      const b = empty();
      for (const k of n.kids) { grow(b, k.box); if (!n.leaf) walk(k, h - 1); }
      if (n.kids.length && (b.x0 !== n.box.x0 || b.y0 !== n.box.y0 || b.x1 !== n.box.x1 || b.y1 !== n.box.y1)) throw new Error('stale box');
    };
    walk(this.root, this.height);
  }
}
