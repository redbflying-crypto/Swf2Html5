// Display-list renderer: composes characters (shapes, text, sprites, buttons...) into SVG.
// Used for frame snapshots and standalone character exports.
import { DefsContext, shapeToSvg } from "./shape.mjs";
import { morphAt, morphBounds } from "./morph.mjs";
import { GlyphRegistry, staticTextToSvg, editTextToSvg } from "./text.mjs";
import { num, paint, svgMatrix, transformAttr, multiply, IDENTITY, svgDocument } from "./util.mjs";

/**
 * Replay a timeline's display-list ops up to (and including) frame index `n` (0-based).
 * Returns a Map depth -> placed object { id, matrix, cxform, ratio, name, clipDepth, filters, blendMode, visible, clipActions }.
 */
export function displayListAt(frames, n) {
  const list = new Map();
  for (let i = 0; i <= n && i < frames.length; i++) {
    for (const o of frames[i].ops) {
      if (o.op === "remove") { list.delete(o.depth); continue; }
      const prev = list.get(o.depth);
      let obj;
      if (!o.move || !prev) obj = { id: o.id, matrix: IDENTITY, cxform: null, ratio: 0 };
      else obj = { ...prev, ...(o.id !== undefined ? { id: o.id } : {}) };
      for (const k of ["matrix", "cxform", "ratio", "name", "clipDepth", "filters", "blendMode", "visible", "clipActions", "className"]) if (o[k] !== undefined) obj[k] = o[k];
      if (obj.id === undefined && prev) obj.id = prev.id;
      list.set(o.depth, obj);
    }
  }
  return list;
}

const BLEND = { 3: "multiply", 4: "screen", 5: "lighten", 6: "darken", 7: "difference", 8: "plus-lighter", 13: "overlay", 14: "hard-light" };

function transformRect(r, m) {
  const pts = [[r.xmin, r.ymin], [r.xmax, r.ymin], [r.xmin, r.ymax], [r.xmax, r.ymax]].map(([x, y]) => [m.a * x + m.c * y + m.tx, m.b * x + m.d * y + m.ty]);
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  return { xmin: Math.min(...xs), xmax: Math.max(...xs), ymin: Math.min(...ys), ymax: Math.max(...ys) };
}
function unionRect(a, b) {
  if (!a) return b; if (!b) return a;
  return { xmin: Math.min(a.xmin, b.xmin), xmax: Math.max(a.xmax, b.xmax), ymin: Math.min(a.ymin, b.ymin), ymax: Math.max(a.ymax, b.ymax) };
}

export class SvgRenderer {
  /**
   * @param {object} swf - parsed SWF
   * @param {object} [opts]
   * @param {(id:number)=>({href,width,height,maskHref?}|null)} [opts.bitmap] - bitmap resolver for bitmap fills
   * @param {(spriteId:number, path:string)=>number} [opts.spriteFrame] - frame index to show for nested sprites (default 0)
   * @param {(variable:string, path:string)=>string|undefined} [opts.textValue] - override text of edit fields
   */
  constructor(swf, opts = {}) {
    this.swf = swf;
    this.dict = swf.dict;
    this.opts = opts;
    this.warnings = new Set(); // accumulates across documents
    this.reset();
  }
  reset() {
    this.ctx = new DefsContext("d", this.opts.bitmap);
    this.glyphs = new GlyphRegistry("g");
    this.charDefs = new Map(); // key -> markup (shapes, texts, morphs at ratio)
    this.filterDefs = new Map();
  }

  /** Defs needed by everything rendered since the last reset(). */
  defsMarkup() {
    return this.glyphs.markup() + [...this.charDefs.values()].join("") + [...this.filterDefs.values()].join("") + this.ctx.defs.join("");
  }

  // ----- leaf characters are emitted once into <defs> and referenced with <use> -----
  defId(key, build) {
    if (!this.charDefs.has(key)) { this.charDefs.set(key, ""); this.charDefs.set(key, `<g id="${key}">${build()}</g>`); }
    return key;
  }

  /** Markup for one character instance (without the placement transform). */
  charMarkup(id, place = {}, path = "", depthLevel = 0) {
    const ch = this.dict.get(id);
    if (!ch) { this.warnings.add(`missing character ${id}`); return ""; }
    switch (ch.type) {
      case "shape": return `<use href="#${this.defId(`c${id}`, () => shapeToSvg(ch, this.ctx))}"/>`;
      case "morph": {
        const r = place.ratio ?? 0;
        return `<use href="#${this.defId(`m${id}_${r}`, () => shapeToSvg(morphAt(ch, r), this.ctx))}"/>`;
      }
      case "text": return `<use href="#${this.defId(`t${id}`, () => staticTextToSvg(ch, this.dict, this.glyphs))}"/>`;
      case "edittext": {
        const override = this.opts.textValue?.(ch.variable, path, place.name);
        if (override === undefined) return `<use href="#${this.defId(`e${id}`, () => editTextToSvg(ch, this.dict, this.glyphs, this.ctx))}"/>`;
        return editTextToSvg(ch, this.dict, this.glyphs, this.ctx, override);
      }
      case "sprite": {
        if (depthLevel > 40) return "";
        const frame = this.opts.spriteFrame?.(id, path) ?? 0;
        return this.displayListMarkup(displayListAt(ch.frames, frame), path, depthLevel + 1);
      }
      case "button": {
        const recs = ch.records.filter((r) => r.up).sort((a, b) => a.depth - b.depth);
        return recs.map((r) => this.wrap(this.charMarkup(r.id, {}, path, depthLevel + 1), r)).join("");
      }
      case "bitmap": {
        const bm = this.opts.bitmap?.(id);
        return bm ? `<image href="${bm.href}" width="${bm.width * 20}" height="${bm.height * 20}"/>` : "";
      }
      case "video": return ""; // video frames are not decoded
      default: this.warnings.add(`unsupported character type ${ch.type} (${id})`); return "";
    }
  }

  colorFilter(cx) {
    const key = `cx_${[cx.rm, cx.gm, cx.bm, cx.am, cx.ra, cx.ga, cx.ba, cx.aa].map((v) => num(v)).join("_").replace(/[.-]/g, (c) => (c === "." ? "p" : "n"))}`;
    if (!this.filterDefs.has(key)) {
      const v = [cx.rm, 0, 0, 0, cx.ra / 255, 0, cx.gm, 0, 0, cx.ga / 255, 0, 0, cx.bm, 0, cx.ba / 255, 0, 0, 0, cx.am, cx.aa / 255].map(num).join(" ");
      this.filterDefs.set(key, `<filter id="${key}" x="-20%" y="-20%" width="140%" height="140%" color-interpolation-filters="sRGB"><feColorMatrix type="matrix" values="${v}"/></filter>`);
    }
    return key;
  }

  effectFilter(filters) {
    const parts = [];
    let i = 0;
    for (const f of filters) {
      const sx = num((f.blurX ?? 0) * 10), sy = num((f.blurY ?? 0) * 10); // px blur radius -> twip std deviation (approx.)
      if (f.type === "blur") parts.push(`<feGaussianBlur in="${i ? "r" + (i - 1) : "SourceGraphic"}" stdDeviation="${sx} ${sy}" result="r${i}"/>`);
      else if (f.type === "dropShadow" || f.type === "glow") {
        const src = i ? "r" + (i - 1) : "SourceGraphic";
        const dx = f.type === "dropShadow" ? num(Math.cos(f.angle) * f.distance * 20) : 0, dy = f.type === "dropShadow" ? num(Math.sin(f.angle) * f.distance * 20) : 0;
        if (f.inner) { this.warnings.add("inner shadow/glow approximated as outer"); }
        parts.push(`<feGaussianBlur in="${src}" stdDeviation="${sx} ${sy}" result="b${i}"/><feOffset in="b${i}" dx="${dx}" dy="${dy}" result="o${i}"/>` +
          `<feFlood flood-color="#${f.color.slice(0, 3).map((v) => v.toString(16).padStart(2, "0")).join("")}" flood-opacity="${num(Math.min(1, f.color[3] / 255 * f.strength))}"/>` +
          `<feComposite in2="o${i}" operator="in" result="s${i}"/>` +
          (f.knockout ? `<feComposite in="s${i}" in2="${src}" operator="out" result="r${i}"/>` : `<feMerge result="r${i}"><feMergeNode in="s${i}"/><feMergeNode in="${src}"/></feMerge>`));
      } else { this.warnings.add(`filter ${f.type} not rendered`); continue; }
      i++;
    }
    if (!parts.length) return null;
    const key = `fx${this.filterDefs.size}`;
    this.filterDefs.set(key, `<filter id="${key}" x="-50%" y="-50%" width="200%" height="200%" color-interpolation-filters="sRGB">${parts.join("")}</filter>`);
    return key;
  }

  /** Apply placement transform, color transform, filters and blend mode around inner markup. */
  wrap(inner, place) {
    if (!inner) return "";
    let attrs = transformAttr(place.matrix);
    const cx = place.cxform;
    if (cx) {
      const onlyAlpha = cx.rm === 1 && cx.gm === 1 && cx.bm === 1 && !cx.ra && !cx.ga && !cx.ba && !cx.aa;
      if (onlyAlpha) { if (cx.am !== 1) attrs += ` opacity="${num(Math.max(0, Math.min(1, cx.am)))}"`; }
      else attrs += ` filter="url(#${this.colorFilter(cx)})"`;
    }
    if (place.visible === 0) attrs += ` visibility="hidden"`;
    if (place.blendMode && BLEND[place.blendMode]) attrs += ` style="mix-blend-mode:${BLEND[place.blendMode]}"`;
    if (place.name) attrs += ` data-name="${place.name}"`;
    let out = `<g${attrs}>${inner}</g>`;
    if (place.filters?.length) { const f = this.effectFilter(place.filters); if (f) out = `<g filter="url(#${f})">${out}</g>`; }
    return out;
  }

  /** Render a display list (Map depth -> place) with clip layers. */
  displayListMarkup(list, path = "", depthLevel = 0) {
    const items = [...list.entries()].sort((a, b) => a[0] - b[0]);
    let out = "";
    const clips = []; // stack of { until, maskId, buf }
    const emit = (s) => { if (clips.length) clips[clips.length - 1].buf += s; else out += s; };
    const closeClips = (depth) => {
      while (clips.length && depth > clips[clips.length - 1].until) {
        const c = clips.pop();
        emit(`<g mask="url(#${c.maskId})">${c.buf}</g>`);
      }
    };
    for (const [depth, place] of items) {
      closeClips(depth);
      const childPath = place.name ? `${path}.${place.name}` : `${path}.d${depth}`;
      const inner = this.charMarkup(place.id, place, childPath, depthLevel);
      if (place.clipDepth) {
        // Mask layer: content forced to opaque white so the mask is binary like Flash clipping.
        const maskId = this.ctx.id();
        this.ensureWhiteFilter();
        this.ctx.defs.push(`<mask id="${maskId}" maskUnits="userSpaceOnUse" x="-1000000" y="-1000000" width="2000000" height="2000000"><g filter="url(#solidwhite)">${this.wrap(inner, { ...place, cxform: null, filters: null })}</g></mask>`);
        clips.push({ until: place.clipDepth, maskId, buf: "" });
        continue;
      }
      emit(this.wrap(inner, place));
    }
    closeClips(Infinity);
    return out;
  }
  ensureWhiteFilter() {
    if (!this.filterDefs.has("solidwhite")) this.filterDefs.set("solidwhite", `<filter id="solidwhite" x="-10%" y="-10%" width="120%" height="120%" color-interpolation-filters="sRGB"><feColorMatrix type="matrix" values="0 0 0 0 1 0 0 0 0 1 0 0 0 0 1 0 0 0 255 0"/></filter>`);
  }

  // ----- bounds -----
  charBounds(id, ratio = 0, depthLevel = 0) {
    const ch = this.dict.get(id);
    if (!ch || depthLevel > 40) return null;
    switch (ch.type) {
      case "shape": return ch.bounds;
      case "morph": return morphBounds(ch);
      case "text": return transformRect(ch.bounds, ch.matrix);
      case "edittext": return ch.bounds;
      case "bitmap": { const bm = this.opts.bitmap?.(id); return bm ? { xmin: 0, ymin: 0, xmax: bm.width * 20, ymax: bm.height * 20 } : null; }
      case "sprite": return this.listBounds(displayListAt(ch.frames, 0), depthLevel + 1);
      case "button": {
        let r = null;
        for (const rec of ch.records.filter((x) => x.up)) { const b = this.charBounds(rec.id, 0, depthLevel + 1); if (b) r = unionRect(r, transformRect(b, rec.matrix)); }
        return r;
      }
      default: return null;
    }
  }
  listBounds(list, depthLevel = 0) {
    let r = null;
    for (const p of list.values()) {
      if (p.clipDepth) continue;
      const b = this.charBounds(p.id, p.ratio, depthLevel);
      if (b) r = unionRect(r, transformRect(b, p.matrix ?? IDENTITY));
    }
    return r;
  }

  // ----- documents -----
  /** Standalone SVG document for one character. */
  characterDocument(id) {
    this.reset();
    const body = this.charMarkup(id, {}, `c${id}`);
    const b = this.charBounds(id) ?? { xmin: 0, ymin: 0, xmax: 20, ymax: 20 };
    return svgDocument(b, body, this.defsMarkup());
  }
  /** Standalone SVG document for one morph shape at a ratio. */
  morphDocument(id, ratio) {
    this.reset();
    const body = this.charMarkup(id, { ratio }, `m${id}`);
    return svgDocument(morphBounds(this.dict.get(id)), body, this.defsMarkup());
  }
  /** Snapshot of root frame `n` (0-based) at stage size. */
  frameDocument(n) {
    this.reset();
    const body = this.displayListMarkup(displayListAt(this.swf.timeline, n), "_root");
    return svgDocument(this.swf.frameSize, body, this.defsMarkup(), this.swf.bgColor);
  }
}

export { svgMatrix, multiply, paint };
