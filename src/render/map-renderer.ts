import type { Archive } from '../formats/archive.js';
import { decodeTile, type TileFeature } from '../formats/mvt.js';
import type { Pt } from '../geom/types.js';
import type { Camera } from './camera.js';
import { placeLabels, type Circle, type LabelCandidate, type PlacedLabel, type PlacementMemory, type Side } from './placement.js';
import { compileStyle, type CompiledLayer, type EvalContext, type LayerStyle } from './style.js';

interface Group { props: Readonly<Record<string, unknown>>; path: Path2D }
interface TileLayerData { extent: number; groups: Group[]; features: TileFeature[] }
type DecodedTile = Map<string, TileLayerData>;

const SERIF = '"Iowan Old Style","Palatino Linotype",Palatino,Georgia,serif';

function fontFor(kind: string, size: number): string {
  return `${kind === 'italic' ? 'italic ' : ''}${kind === 'bold' ? '700 ' : kind === 'spaced' ? '600 ' : '500 '}${size.toFixed(1)}px ${SERIF}`;
}

/** Vector-tile map on a 2-D canvas: fills and lines in tile space, labels in screen space with shared collision. */
export class MapRenderer {
  private readonly layers: CompiledLayer[];
  private readonly cache = new Map<string, DecodedTile | null>();
  private readonly memory: PlacementMemory = { shown: new Map() };
  private readonly alpha = new Map<string, number>();
  private readonly widths = new Map<string, number>();
  labelsPlaced = 0;

  constructor(private readonly archive: Archive, private readonly maxTileZoom: number, style: readonly LayerStyle[], private readonly measureCtx: CanvasRenderingContext2D) {
    this.layers = compileStyle(style);
  }

  private tile(z: number, x: number, y: number): DecodedTile | null {
    const k = `${z}/${x}/${y}`;
    let t = this.cache.get(k);
    if (t !== undefined) return t;
    const b = this.archive.tile(z, x, y);
    t = null;
    if (b) {
      t = new Map();
      for (const l of decodeTile(b)) {
        // Features that can only look the same share one path.
        const groups = new Map<string, Group>();
        for (const f of l.features) {
          if (f.kind === 'point') continue;
          const { name: _name, ...rest } = f.properties, key = JSON.stringify(rest);
          let g = groups.get(key);
          if (!g) { g = { props: rest, path: new Path2D() }; groups.set(key, g); }
          for (const p of f.paths) {
            p.forEach((q, i) => { if (i) g.path.lineTo(q[0], q[1]); else g.path.moveTo(q[0], q[1]); });
            if (f.kind === 'polygon') g.path.closePath();
          }
        }
        t.set(l.name, { extent: l.extent, groups: [...groups.values()], features: l.features });
      }
    }
    if (this.cache.size > 260) this.cache.delete(this.cache.keys().next().value!);
    this.cache.set(k, t);
    return t;
  }

  /** Draw one frame; true when labels are still fading and another frame is wanted. */
  draw(ctx: CanvasRenderingContext2D, cam: Camera, dpr: number, fade: boolean, blockers: readonly Circle[] = []): boolean {
    const tz = Math.max(0, Math.min(this.maxTileZoom, Math.floor(cam.zoom + 0.35))), n = 2 ** tz, px = (cam.side / n) * cam.scale;
    const view = cam.tiles(tz).map(t => ({ ...t, data: this.tile(tz, t.x, t.y) })).filter(t => t.data);
    const c = Math.cos(cam.bearing), s = Math.sin(cam.bearing);
    ctx.lineJoin = 'round';
    for (const l of this.layers) {
      if (cam.zoom < l.minzoom || cam.zoom >= l.maxzoom || (l.type !== 'fill' && l.type !== 'line')) continue;
      for (const t of view) {
        const data = t.data!.get(l.source);
        if (!data) continue;
        const o = cam.project((t.x * cam.side) / n, (t.y * cam.side) / n), k = px / data.extent;
        ctx.save();
        ctx.setTransform(dpr * c * k, dpr * s * k, -dpr * s * k, dpr * c * k, dpr * o[0], dpr * o[1]);
        // The buffer round each tile is cut off here. Upright maps cut on whole device pixels, so neighbours meet
        // without a seam or an overlap; turned maps cut a little late instead.
        ctx.beginPath();
        if (cam.bearing === 0) {
          const q = [o[0], o[1], o[0] + px, o[1] + px].map(v => Math.round(v * dpr)) as [number, number, number, number];
          ctx.setTransform(1, 0, 0, 1, 0, 0);
          ctx.rect(q[0], q[1], q[2] - q[0], q[3] - q[1]); ctx.clip();
          ctx.setTransform(dpr * k, 0, 0, dpr * k, dpr * o[0], dpr * o[1]);
        } else {
          const e = 0.3 / k;
          ctx.rect(-e, -e, data.extent + 2 * e, data.extent + 2 * e); ctx.clip();
        }
        for (const g of data.groups) {
          const ev: EvalContext = { zoom: cam.zoom, props: g.props };
          if (!l.filter(ev)) continue;
          this.paint(ctx, l, ev, g.path, k);
        }
        ctx.restore();
      }
    }
    return this.drawLabels(ctx, cam, dpr, tz, view as { x: number; y: number; data: DecodedTile }[], fade, blockers);
  }

  private paint(ctx: CanvasRenderingContext2D, l: CompiledLayer, ev: EvalContext, path: Path2D, k: number): void {
    const p = l.paint, opacity = p['opacity'] ? Number(p['opacity'](ev)) : 1;
    if (opacity <= 0.01) return;
    ctx.globalAlpha = opacity;
    if (l.type === 'fill') {
      ctx.fillStyle = String(p['color']?.(ev) ?? '#000');
      ctx.fill(path, 'evenodd');
      if (p['outline']) { ctx.strokeStyle = String(p['outline'](ev)); ctx.lineWidth = 1 / k; ctx.stroke(path); }
      return;
    }
    const w = Number(p['width']?.(ev) ?? 1);
    ctx.lineCap = l.dash.length ? 'butt' : ((p['cap']?.(ev) ?? 'round') as CanvasLineCap);
    ctx.setLineDash(l.dash.map(d => d / k));
    if (p['casing']) {
      ctx.strokeStyle = String(p['casing'](ev));
      ctx.lineWidth = (w + 2 * Number(p['casing-width']?.(ev) ?? 1)) / k;
      ctx.stroke(path);
    }
    ctx.strokeStyle = String(p['color']?.(ev) ?? '#000');
    ctx.lineWidth = w / k;
    ctx.stroke(path);
  }

  private measure(font: string, size: number): (t: string) => number {
    return t => {
      const k = `${font}|${t}`;
      let w = this.widths.get(k);
      if (w === undefined) {
        this.measureCtx.font = fontFor(font, 100);
        w = this.measureCtx.measureText(t).width / 100;
        this.widths.set(k, w);
      }
      return w * size + (font === 'spaced' ? t.length * size * 0.14 : 0);
    };
  }

  private drawLabels(ctx: CanvasRenderingContext2D, cam: Camera, dpr: number, tz: number, view: { x: number; y: number; data: DecodedTile }[], fade: boolean, blockers: readonly Circle[]): boolean {
    const n = 2 ** tz, cands: LabelCandidate[] = [], look = new Map<string, { font: string; color: string; halo: string; hw: number; marker: string | null; ms: number; mc: string; at: Pt | null }>();
    const longest = new Map<string, number>();
    for (const l of this.layers) {
      if (cam.zoom < l.minzoom || cam.zoom >= l.maxzoom || (l.type !== 'label' && l.type !== 'line-label')) continue;
      for (const t of view) {
        const data = t.data.get(l.source);
        if (!data) continue;
        const at = (p: Pt): Pt => cam.project(((t.x + p[0] / data.extent) * cam.side) / n, ((t.y + p[1] / data.extent) * cam.side) / n);
        for (const f of data.features) {
          const ev: EvalContext = { zoom: cam.zoom, props: f.properties };
          if (!l.filter(ev)) continue;
          const p = l.paint, get = (k: string, d: string | number): string | number => { const v = p[k]?.(ev); return v === undefined || v === null ? d : (v as string | number); };
          const text = String(get('text', ''));
          if (!text) continue;
          const size = Number(get('size', 12)), font = String(get('font', 'plain'));
          let key = `${l.id}:${f.id ?? text}`;
          const base = { text, size, priority: Number(get('priority', 50)), layer: l.id };
          let anchor: Pt | null = null;
          if (l.type === 'label') {
            if (look.has(key) || !f.paths[0]) continue;
            anchor = at(f.paths[0][0]!);
            if (anchor[0] < -60 || anchor[1] < -60 || anchor[0] > cam.width + 60 || anchor[1] > cam.height + 60) continue;
            const sides: Side[] = get('anchor', '') === 'centre' ? ['centre'] : ['right', 'left', 'above', 'below'];
            cands.push({ ...base, key, anchor, gap: Number(get('marker-size', 0)) + (p['marker'] ? 1 : 0), sides });
          } else {
            // Street names share one label per name and neighbourhood; rivers one per feature.
            if (l.source === 'streets') key = `${l.id}:${text}`;
            const path = f.paths.reduce((a, b) => (b.length > a.length ? b : a)).map(at), len = path.reduce((s2, q, i) => (i ? s2 + Math.hypot(q[0] - path[i - 1]![0], q[1] - path[i - 1]![1]) : 0), 0);
            if (len < text.length * size * 0.5 || (longest.get(key) ?? 0) >= len) continue;
            longest.set(key, len);
            const old = cands.findIndex(q => q.key === key), cand = { ...base, key, path };
            if (old >= 0) cands[old] = cand; else cands.push(cand);
          }
          look.set(key, { font, color: String(get('color', '#000')), halo: String(get('halo', '#fff')), hw: Number(get('halo-width', 2)), marker: p['marker'] ? String(get('marker', 'dot')) : null, ms: Number(get('marker-size', 3)), mc: String(get('marker-color', '#000')), at: anchor });
        }
      }
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.globalAlpha = 1;
    ctx.setLineDash([]);
    for (const q of cands) {
      const k = look.get(q.key)!;
      if (k.marker && k.at) drawMarker(ctx, k.marker, k.at, k.ms, k.mc);
    }
    const placed = placeLabels(cands, (t, size, c) => this.measure(look.get(c.key)!.font, size)(t), { width: cam.width, height: cam.height }, this.memory, blockers);
    this.labelsPlaced = placed.length;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    let more = false;
    const live = new Set<string>();
    for (const p of placed) {
      const k = look.get(p.candidate.key)!;
      live.add(p.candidate.key);
      const a = fade ? Math.min(1, (this.alpha.get(p.candidate.key) ?? 0) + 0.14) : 1;
      this.alpha.set(p.candidate.key, a);
      if (a < 1) more = true;
      this.text(ctx, p, k, a, dpr);
    }
    for (const k of this.alpha.keys()) if (!live.has(k)) this.alpha.delete(k);
    ctx.globalAlpha = 1;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return more;
  }

  private text(ctx: CanvasRenderingContext2D, p: PlacedLabel, k: { font: string; color: string; halo: string; hw: number }, a: number, dpr: number): void {
    ctx.globalAlpha = a;
    ctx.font = fontFor(k.font, p.candidate.size);
    ctx.lineJoin = 'round';
    const glyphs = k.font === 'spaced' && p.glyphs.length === 1 ? spread(p, ctx) : p.glyphs;
    for (const pass of [0, 1]) for (const g of glyphs) {
      const c = Math.cos(g.angle), s = Math.sin(g.angle);
      ctx.setTransform(dpr * c, dpr * s, -dpr * s, dpr * c, dpr * g.x, dpr * g.y);
      if (pass === 0) { ctx.strokeStyle = k.halo; ctx.lineWidth = k.hw; ctx.strokeText(g.text, 0, 0); } else { ctx.fillStyle = k.color; ctx.fillText(g.text, 0, 0); }
    }
  }
}

/** Letter-spaced text as single glyphs. */
function spread(p: PlacedLabel, ctx: CanvasRenderingContext2D): { text: string; x: number; y: number; angle: number }[] {
  const g = p.glyphs[0]!, chars = [...g.text], w = chars.map(c => ctx.measureText(c).width), extra = p.candidate.size * 0.14;
  let x = g.x - (w.reduce((s, v) => s + v, 0) + extra * (chars.length - 1)) / 2;
  return chars.map((text, i) => { const at = x + w[i]! / 2; x += w[i]! + extra; return { text, x: at, y: g.y, angle: 0 }; });
}

function drawMarker(ctx: CanvasRenderingContext2D, kind: string, p: Pt, r: number, colour: string): void {
  ctx.beginPath();
  if (kind === 'star') {
    for (let i = 0; i < 10; i++) {
      const q = i % 2 ? r * 0.45 : r * 1.25, a = -Math.PI / 2 + (i * Math.PI) / 5;
      if (i) ctx.lineTo(p[0] + q * Math.cos(a), p[1] + q * Math.sin(a)); else ctx.moveTo(p[0] + q * Math.cos(a), p[1] + q * Math.sin(a));
    }
    ctx.closePath();
  } else ctx.arc(p[0], p[1], r, 0, 7);
  ctx.fillStyle = kind === 'ring' ? '#fffaf0' : colour;
  ctx.fill();
  ctx.lineWidth = kind === 'ring' ? 1.8 : 1;
  ctx.strokeStyle = kind === 'ring' ? colour : '#fffaf0';
  ctx.stroke();
}
