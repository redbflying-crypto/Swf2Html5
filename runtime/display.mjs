// Display objects for the HTML5 runtime: movie clips, buttons, text fields, shapes, morphs, bitmaps.
// Each display object owns an SVG <g> element (coordinates in twips) and an ActionScript object.
import { DO, PRIM, defineHidden } from "./avm1.mjs";
import { shapeToSvg, DefsContext } from "../src/svg/shape.mjs";
import { morphAt } from "../src/svg/morph.mjs";
import { layoutText, parseFlashHtml, plainParagraphs, baseFormat, GUTTER } from "../src/svg/text.mjs";

export const SVGNS = "http://www.w3.org/2000/svg";
export const TIMELINE_DEPTH = -16384; // timeline depth d is AS depth d - 16384
const IDENT = Object.freeze({ a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 });
const svg = (tag, attrs = {}) => { const e = document.createElementNS(SVGNS, tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); return e; };
const n4 = (v) => (Number.isInteger(v) ? String(v) : String(Math.round(v * 10000) / 10000));
const matrixAttr = (m) => `matrix(${n4(m.a)} ${n4(m.b)} ${n4(m.c)} ${n4(m.d)} ${n4(m.tx)} ${n4(m.ty)})`;
export function multiply(o, i) {
  return { a: o.a * i.a + o.c * i.b, b: o.b * i.a + o.d * i.b, c: o.a * i.c + o.c * i.d, d: o.b * i.c + o.d * i.d, tx: o.a * i.tx + o.c * i.ty + o.tx, ty: o.b * i.tx + o.d * i.ty + o.ty };
}
export function invert(m) {
  const det = m.a * m.d - m.b * m.c;
  if (!det) return { ...IDENT };
  return { a: m.d / det, b: -m.b / det, c: -m.c / det, d: m.a / det, tx: (m.c * m.ty - m.d * m.tx) / det, ty: (m.b * m.tx - m.a * m.ty) / det };
}
const apply = (m, x, y) => ({ x: m.a * x + m.c * y + m.tx, y: m.b * x + m.d * y + m.ty });
const BLEND = { 3: "multiply", 4: "screen", 5: "lighten", 6: "darken", 7: "difference", 8: "plus-lighter", 13: "overlay", 14: "hard-light" };
const BLEND_NAMES = ["normal", "normal", "layer", "multiply", "screen", "lighten", "darken", "difference", "add", "subtract", "invert", "alpha", "erase", "overlay", "hardlight"];

let instanceCounter = 0;
let filterCounter = 0;

// =====================================================================================
export class DisplayObject {
  constructor(player, movie, charId) {
    this.player = player;
    this.movie = movie;
    this.charId = charId;
    this.parent = null;
    this.depth = 0;
    this.name = "";
    this.matrix = IDENT;
    this.cxform = null;
    this.visible = true;
    this.clipDepth = 0;
    this.scripted = false; // transform changed by ActionScript: timeline no longer moves it
    this.removed = false;
    this.el = svg("g");
    this.el.__do = this;
    this.as = undefined;
  }
  get kind() { return "object"; }
  initAs(proto) {
    const o = Object.create(proto);
    defineHidden(o, DO, this);
    this.as = o;
    return o;
  }

  // ---------- hierarchy ----------
  root() { let d = this; while (d.parent) d = d.parent; return d; }
  levelOf() { return this.root().level ?? 0; }
  targetPath() {
    if (!this.parent) return `_level${this.level ?? 0}`;
    return `${this.parent.targetPath()}.${this.name}`;
  }
  slashPath() {
    if (!this.parent) return "/";
    const p = this.parent.slashPath();
    return (p === "/" ? "/" : p + "/") + this.name;
  }
  globalMatrix() {
    let m = this.matrix;
    for (let p = this.parent; p; p = p.parent) m = multiply(p.matrix, m);
    return m;
  }

  // ---------- rendering state ----------
  setMatrix(m) { this.matrix = m; this.el.setAttribute("transform", matrixAttr(m)); }
  setColorTransform(cx) {
    this.cxform = cx;
    const el = this.el;
    if (!cx) { el.removeAttribute("opacity"); this.setFilterPart("cx", null); return; }
    const onlyAlpha = cx.rm === 1 && cx.gm === 1 && cx.bm === 1 && !cx.ra && !cx.ga && !cx.ba && !cx.aa;
    if (onlyAlpha) {
      this.setFilterPart("cx", null);
      if (cx.am === 1) el.removeAttribute("opacity"); else el.setAttribute("opacity", n4(Math.max(0, Math.min(1, cx.am))));
    } else {
      el.removeAttribute("opacity");
      const v = [cx.rm, 0, 0, 0, cx.ra / 255, 0, cx.gm, 0, 0, cx.ga / 255, 0, 0, cx.bm, 0, cx.ba / 255, 0, 0, 0, cx.am, cx.aa / 255].map(n4).join(" ");
      this.setFilterPart("cx", `<feColorMatrix type="matrix" values="${v}"/>`);
    }
  }
  /** Filters are composed from named parts (color transform + bitmap filters). */
  setFilterPart(key, markup) {
    this.filterParts ??= {};
    if (markup) this.filterParts[key] = markup; else delete this.filterParts[key];
    const parts = Object.values(this.filterParts);
    if (!parts.length) { this.el.removeAttribute("filter"); this.filterEl?.remove(); this.filterEl = null; return; }
    if (!this.filterEl) {
      this.filterEl = svg("filter", { id: `fx${++filterCounter}`, x: "-50%", y: "-50%", width: "200%", height: "200%", "color-interpolation-filters": "sRGB" });
      this.player.defsEl.appendChild(this.filterEl);
    }
    // Bitmap filters first, then the color transform (Flash applies cxform after filters).
    const ordered = [this.filterParts.fx, this.filterParts.cx].filter(Boolean);
    this.filterEl.innerHTML = ordered.join("");
    this.el.setAttribute("filter", `url(#${this.filterEl.id})`);
  }
  setVisible(v) { this.visible = v; if (v) this.el.removeAttribute("visibility"); else this.el.setAttribute("visibility", "hidden"); }
  setBlendMode(m) {
    this.blendMode = m;
    const css = BLEND[m];
    if (css) this.el.style.mixBlendMode = css; else this.el.style.removeProperty("mix-blend-mode");
  }
  setBitmapFilters(list) {
    this.bitmapFilters = list;
    if (!list?.length) { this.setFilterPart("fx", null); return; }
    let src = "SourceGraphic", out = "";
    list.forEach((f, i) => {
      const sx = n4((f.blurX ?? 0) * 10), sy = n4((f.blurY ?? 0) * 10);
      if (f.type === "blur") { out += `<feGaussianBlur in="${src}" stdDeviation="${sx} ${sy}" result="r${i}"/>`; src = `r${i}`; return; }
      if (f.type === "dropShadow" || f.type === "glow") {
        const dx = f.type === "dropShadow" ? n4(Math.cos(f.angle) * f.distance * 20) : 0, dy = f.type === "dropShadow" ? n4(Math.sin(f.angle) * f.distance * 20) : 0;
        const col = `#${f.color.slice(0, 3).map((v) => v.toString(16).padStart(2, "0")).join("")}`;
        out += `<feGaussianBlur in="SourceAlpha" stdDeviation="${sx} ${sy}" result="b${i}"/><feOffset in="b${i}" dx="${dx}" dy="${dy}" result="o${i}"/>` +
          `<feFlood flood-color="${col}" flood-opacity="${n4(Math.min(1, (f.color[3] / 255) * (f.strength ?? 1)))}"/><feComposite in2="o${i}" operator="in" result="s${i}"/>` +
          (f.knockout ? `<feComposite in="s${i}" in2="${src}" operator="out" result="r${i}"/>` : `<feMerge result="r${i}"><feMergeNode in="s${i}"/><feMergeNode in="${src}"/></feMerge>`);
        src = `r${i}`;
      }
    });
    this.setFilterPart("fx", out || null);
  }

  /** Apply a timeline PlaceObject record. */
  applyPlace(p, isNew) {
    if (p.matrix && (isNew || !this.scripted)) this.setMatrix(p.matrix);
    if (p.cxform !== undefined && (isNew || !this.scripted)) this.setColorTransform(p.cxform);
    if (p.ratio !== undefined && this.setRatio) this.setRatio(p.ratio);
    if (p.filters) this.setBitmapFilters(p.filters);
    if (p.blendMode !== undefined) this.setBlendMode(p.blendMode);
    if (p.visible !== undefined) this.setVisible(!!p.visible);
    if (isNew && p.clipDepth) this.clipDepth = p.clipDepth + TIMELINE_DEPTH;
  }

  // ---------- AS display properties ----------
  localBounds() {
    try { const b = this.el.getBBox(); return { xmin: b.x, ymin: b.y, xmax: b.x + b.width, ymax: b.y + b.height }; }
    catch { return { xmin: 0, ymin: 0, xmax: 0, ymax: 0 }; }
  }
  boundsIn(space) {
    const b = this.localBounds();
    if (b.xmax - b.xmin === 0 && b.ymax - b.ymin === 0 && b.xmin === 0) return { xmin: 0, ymin: 0, xmax: 0, ymax: 0, empty: true };
    let m = this.globalMatrix();
    if (space) m = multiply(invert(space.globalMatrix()), m);
    return transformBounds(b, m);
  }
  parentBounds() { this.player.flushOrder(); const b = this.localBounds(); return transformBounds(b, this.matrix); }
  getProp(name) {
    const m = this.matrix;
    switch (name) {
      case "_x": return m.tx / 20;
      case "_y": return m.ty / 20;
      case "_xscale": return Math.hypot(m.a, m.b) * 100 * (this.flipX ? -1 : 1);
      case "_yscale": return Math.hypot(m.c, m.d) * 100;
      case "_rotation": { let r = (Math.atan2(m.b, m.a) * 180) / Math.PI; if (this.flipX) r = (r + 360) % 360 - 180; return Math.round(r * 1e6) / 1e6; }
      case "_alpha": return (this.cxform ? this.cxform.am : 1) * 100;
      case "_visible": return this.visible;
      case "_width": { const b = this.parentBounds(); return (b.xmax - b.xmin) / 20; }
      case "_height": { const b = this.parentBounds(); return (b.ymax - b.ymin) / 20; }
      case "_name": return this.name;
      case "_target": return this.slashPath();
      case "_parent": return this.parent?.as;
      case "_root": return this.root().as;
      case "_currentframe": return this.currentFrame ?? 1;
      case "_totalframes": return this.totalFrames ?? 1;
      case "_framesloaded": return this.totalFrames ?? 1;
      case "_url": return this.movie?.url ?? "";
      case "_droptarget": return this.player.dropTarget ? this.player.dropTarget.slashPath() : "";
      case "_xmouse": return this.mouse().x;
      case "_ymouse": return this.mouse().y;
      case "_highquality": return 1;
      case "_quality": return "HIGH";
      case "_focusrect": return this.focusrect ?? true;
      case "_soundbuftime": return 5;
      case "_lockroot": return !!this.lockroot;
    }
    const lv = /^_level(\d+)$/.exec(name);
    if (lv) return this.player.level(Number(lv[1]))?.as;
    return undefined;
  }
  setProp(name, v) {
    const R = this.player.realm;
    const num = () => R.toNumber(v);
    const m = { ...this.matrix };
    switch (name) {
      case "_x": { const n = num(); if (Number.isNaN(n)) return; m.tx = n * 20; break; }
      case "_y": { const n = num(); if (Number.isNaN(n)) return; m.ty = n * 20; break; }
      case "_xscale": {
        const n = num(); if (Number.isNaN(n)) return;
        const rot = Math.atan2(m.b, m.a), s = n / 100;
        m.a = s * Math.cos(rot); m.b = s * Math.sin(rot);
        break;
      }
      case "_yscale": {
        const n = num(); if (Number.isNaN(n)) return;
        const rot = Math.atan2(-m.c, m.d), s = n / 100;
        m.c = -s * Math.sin(rot); m.d = s * Math.cos(rot);
        break;
      }
      case "_rotation": {
        let n = num(); if (Number.isNaN(n)) return;
        n = ((n % 360) + 540) % 360 - 180;
        const rx = Math.atan2(m.b, m.a), ry = Math.atan2(-m.c, m.d);
        const r = (n * Math.PI) / 180, skew = ry - rx;
        const sx = Math.hypot(m.a, m.b), sy = Math.hypot(m.c, m.d);
        m.a = sx * Math.cos(r); m.b = sx * Math.sin(r); m.c = -sy * Math.sin(r + skew); m.d = sy * Math.cos(r + skew);
        break;
      }
      case "_width": case "_height": {
        const n = num(); if (Number.isNaN(n) || n < 0) return;
        this.player.flushOrder();
        const lb = this.localBounds();
        const local = name === "_width" ? lb.xmax - lb.xmin : lb.ymax - lb.ymin;
        if (!local) return;
        const target = n * 20;
        if (m.b === 0 && m.c === 0) {
          // Unrotated: the scale follows directly from the local size (works even when the scale is 0).
          if (name === "_width") m.a = (m.a < 0 ? -1 : 1) * target / local;
          else m.d = (m.d < 0 ? -1 : 1) * target / local;
        } else {
          const cur = name === "_width" ? this.getProp("_width") : this.getProp("_height");
          if (!cur) return;
          const f = n / cur;
          if (name === "_width") { m.a *= f; m.b *= f; } else { m.c *= f; m.d *= f; }
        }
        break;
      }
      case "_alpha": {
        const n = num(); if (Number.isNaN(n)) return;
        const c = this.cxform ? { ...this.cxform } : { rm: 1, gm: 1, bm: 1, am: 1, ra: 0, ga: 0, ba: 0, aa: 0 };
        c.am = n / 100;
        this.setColorTransform(c);
        this.scripted = true;
        return;
      }
      case "_visible": this.setVisible(R.toBoolean(v)); return;
      case "_name": this.rename(R.toString(v)); return;
      case "_focusrect": this.focusrect = R.toBoolean(v); return;
      case "_lockroot": this.lockroot = R.toBoolean(v); return;
      default: return;
    }
    this.scripted = true;
    this.setMatrix(m);
  }
  rename(n) { const p = this.parent; this.name = n; p?.nameIndexDirty?.(); }
  mouse() {
    const g = this.player.mouse;
    const p = apply(invert(this.globalMatrix()), g.x * 20, g.y * 20);
    return { x: p.x / 20, y: p.y / 20 };
  }

  // lifecycle hooks (overridden)
  tick() {}
  onAdded() {}
  destroy() {
    this.removed = true;
    this.el.remove();
    this.filterEl?.remove();
  }
}

export function transformBounds(b, m) {
  const pts = [apply(m, b.xmin, b.ymin), apply(m, b.xmax, b.ymin), apply(m, b.xmin, b.ymax), apply(m, b.xmax, b.ymax)];
  const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y);
  return { xmin: Math.min(...xs), xmax: Math.max(...xs), ymin: Math.min(...ys), ymax: Math.max(...ys) };
}

// =====================================================================================
/** Shapes, static text and bitmaps: a <use> of a definition. */
export class Graphic extends DisplayObject {
  constructor(player, movie, charId, def) {
    super(player, movie, charId);
    this.def = def;
    if (def.type === "bitmap") {
      const img = svg("image", { href: movie.fix(def.href), width: def.width * 20, height: def.height * 20, preserveAspectRatio: "none" });
      this.el.appendChild(img);
    } else if (def.type === "video") {
      this.el.appendChild(svg("rect", { width: def.width * 20, height: def.height * 20, fill: "#000", "fill-opacity": "0.15" }));
    } else {
      const id = movie.ensureChar(charId);
      this.el.appendChild(svg("use", { href: `#${id}` }));
    }
  }
  get kind() { return "shape"; }
}

export class Morph extends DisplayObject {
  constructor(player, movie, charId, def) {
    super(player, movie, charId);
    this.def = def;
    this.ratio = -1;
    this.setRatio(0);
  }
  get kind() { return "shape"; }
  setRatio(r) {
    if (r === this.ratio) return;
    this.ratio = r;
    const id = this.movie.ensureMorph(this.charId, r);
    this.el.innerHTML = `<use href="#${id}"/>`;
  }
}

// =====================================================================================
export class MovieClip extends DisplayObject {
  constructor(player, movie, charId, frames, totalFrames) {
    super(player, movie, charId);
    this.children = new Map();
    this.frames = frames ?? [];
    this.totalFrames = Math.max(1, totalFrames ?? this.frames.length);
    this.currentFrame = 0;
    this.playing = true;
    this.labels = new Map();
    this.frames.forEach((f, i) => f.labels?.forEach((l) => this.labels.set(l.toLowerCase(), i + 1)));
    this.gfx = svg("g");
    this.el.appendChild(this.gfx);
    this.orderDirty = false;
    this.clipActions = null;
  }
  get kind() { return "movieclip"; }

  // ---------- children ----------
  childByName(name) {
    if (typeof name !== "string" || !name) return undefined;
    let found;
    for (const c of this.children.values()) if (c.as && c.name === name && !c.removed) { if (!found || c.depth < found.depth) found = c; }
    if (found) return found;
    const lower = name.toLowerCase();
    for (const c of this.children.values()) if (c.as && c.name.toLowerCase() === lower && !c.removed) return c;
    return undefined;
  }
  childNames() { return [...this.children.values()].filter((c) => c.name && c.as).map((c) => c.name); }
  nameIndexDirty() {}
  addChild(child, depth) {
    const old = this.children.get(depth);
    if (old) this.removeChildAt(depth, true);
    child.parent = this;
    child.depth = depth;
    this.children.set(depth, child);
    this.el.appendChild(child.el);
    this.markOrder();
    return child;
  }
  removeChildAt(depth, silent) {
    const c = this.children.get(depth);
    if (!c) return;
    this.children.delete(depth);
    this.player.unloadTree(c);
    this.markOrder();
  }
  markOrder() { if (!this.orderDirty) { this.orderDirty = true; this.player.dirtyClips.add(this); } }
  /** Re-append children in depth order and build mask groups for clip layers. */
  flushOrder() {
    this.orderDirty = false;
    const kids = [...this.children.entries()].sort((a, b) => a[0] - b[0]).map((e) => e[1]);
    for (const m of this.maskEls ?? []) m.remove();
    this.maskEls = [];
    let container = this.el;
    let clipUntil = -Infinity;
    for (const c of kids) {
      if (c.depth > clipUntil) container = this.el;
      if (c.clipDepth && !c.removed) {
        const id = `mk${++filterCounter}`;
        const mask = svg("mask", { id, maskUnits: "userSpaceOnUse", x: "-1000000", y: "-1000000", width: "2000000", height: "2000000" });
        const white = svg("g", { filter: "url(#solidwhite)" });
        white.appendChild(c.el);
        mask.appendChild(white);
        this.el.appendChild(mask);
        const g = svg("g", { mask: `url(#${id})` });
        this.el.appendChild(g);
        this.maskEls.push(mask, g);
        container = g;
        clipUntil = c.clipDepth;
        continue;
      }
      if (c.maskTarget) continue; // lives inside a <mask> (setMask)
      container.appendChild(c.el);
    }
  }

  // ---------- timeline ----------
  frameOps(i) { return this.frames[i - 1]?.ops ?? []; }
  /** Enter the next frame during normal playback. */
  advance() {
    if (!this.playing || this.totalFrames <= 1) return; // single-frame clips never re-enter their frame
    let next = this.currentFrame + 1;
    if (next > this.totalFrames) { next = 1; this.seek(1); }
    else this.applyFrame(next);
    this.enterFrameScripts(next);
  }
  /** Apply one frame's display-list ops incrementally. */
  applyFrame(n) {
    this.applying = n;
    for (const op of this.frameOps(n)) this.execOp(op);
    this.currentFrame = n;
  }
  execOp(op) {
    const depth = op.depth + TIMELINE_DEPTH;
    if (op.op === "remove") {
      const c = this.children.get(depth);
      if (c && !c.dynamic) this.removeChildAt(depth);
      return;
    }
    const existing = this.children.get(depth);
    if (op.move && existing && (op.id === undefined || op.id === existing.charId)) { existing.applyPlace(op, false); return; }
    if (op.id === undefined) { existing?.applyPlace(op, false); return; }
    const keep = op.move && existing ? { matrix: existing.matrix, cxform: existing.cxform, name: existing.name } : null;
    const place = keep ? { ...keep, ...op } : op;
    const child = this.player.placeTimelineChild(this, place, depth);
    if (child) child.placedAt = this.applying ?? 1;
  }
  /** Jump to frame n (1-based) by reconciling the timeline part of the display list. */
  seek(n) {
    n = Math.max(1, Math.min(this.totalFrames, n));
    if (n === this.currentFrame + 1) { this.applyFrame(n); return; }
    // Accumulated placement state per depth at frame n; placedAt = frame where its character was placed.
    const target = new Map();
    for (let i = 1; i <= n; i++) {
      for (const op of this.frameOps(i)) {
        const d = op.depth + TIMELINE_DEPTH;
        if (op.op === "remove") { target.delete(d); continue; }
        const prev = target.get(d);
        const replaced = !prev || !op.move || (op.id !== undefined && op.id !== prev.id);
        if (!prev && op.id === undefined) continue;
        const next = op.move && prev ? { ...prev, ...op, id: op.id ?? prev.id } : { ...op };
        next.placedAt = replaced ? i : prev.placedAt;
        target.set(d, next);
      }
    }
    for (const [d, c] of [...this.children]) {
      if (c.dynamic || d >= 0) continue;
      const t = target.get(d);
      if (!t || t.id !== c.charId || (c.placedAt !== undefined && t.placedAt !== c.placedAt)) this.removeChildAt(d);
    }
    for (const [d, p] of target) {
      const c = this.children.get(d);
      if (c && c.charId === p.id) { c.applyPlace({ ...p, clipDepth: undefined }, false); continue; }
      const child = this.player.placeTimelineChild(this, p, d);
      if (child) child.placedAt = p.placedAt;
    }
    this.currentFrame = n;
  }
  enterFrameScripts(n) {
    const f = this.frames[n - 1];
    if (!f) return;
    for (const b of f.actions ?? []) this.player.queue(this, this.movie.block(b));
    for (const s of f.sounds ?? []) this.player.sounds.startTag(this, s);
    this.player.sounds.streamFrame(this, n);
  }
  gotoFrame(n, stop) {
    n = Math.trunc(n);
    if (!Number.isFinite(n)) return;
    n = Math.max(1, Math.min(this.totalFrames, n));
    this.playing = !stop;
    if (n === this.currentFrame) { if (!stop) this.player.sounds.streamFrame(this, n, true); return; }
    this.seek(n);
    this.enterFrameScripts(n);
    if (stop) this.player.sounds.stopStream(this);
  }
  gotoLabel(label, stop) {
    const n = this.labels.get(String(label).toLowerCase());
    if (n !== undefined) this.gotoFrame(n, stop);
    else if (/^\d+$/.test(String(label))) this.gotoFrame(Number(label), stop);
  }
  play() { if (this.totalFrames > 1) this.playing = true; }
  stop() { this.playing = false; this.player.sounds.stopStream(this); }
  nextFrame() { this.gotoFrame(this.currentFrame + 1, true); }
  prevFrame() { this.gotoFrame(this.currentFrame - 1, true); }
  callFrame(f) {
    const n = typeof f === "number" ? f : this.labels.get(String(f).toLowerCase());
    const fr = this.frames[(n ?? 0) - 1];
    if (!fr) return;
    for (const b of fr.actions ?? []) this.player.avm.runBlock(this.movie.block(b), this);
  }

  // ---------- events ----------
  hasClipEvent(name) { return !!this.clipActions?.some((c) => c.events.includes(name)); }
  clipEvent(name, immediate = false) {
    if (!this.clipActions) return;
    for (const c of this.clipActions) {
      if (!c.events.includes(name)) continue;
      const block = this.movie.block(c.block);
      if (immediate) this.player.avm.runBlock(block, this);
      else this.player.queue(this, block);
    }
  }

  // ---------- drawing API ----------
  gfxState() { return (this.g ??= { fill: null, fillD: "", line: null, lineD: "", x: 0, y: 0, defs: 0 }); }
  flushFill() {
    const g = this.gfxState();
    if (g.fill && /[LQ]/.test(g.fillD)) this.gfx.appendChild(svg("path", { d: g.fillD + "Z", ...g.fill, "fill-rule": "evenodd" }));
    g.fillD = g.fill ? `M${g.x} ${g.y}` : "";
  }
  flushLine() {
    const g = this.gfxState();
    if (g.line && /[LQ]/.test(g.lineD)) this.gfx.appendChild(svg("path", { d: g.lineD, fill: "none", ...g.line }));
    g.lineD = g.line ? `M${g.x} ${g.y}` : "";
  }
}

// =====================================================================================
export class Button extends DisplayObject {
  constructor(player, movie, charId, def) {
    super(player, movie, charId);
    this.def = def;
    this.state = null;
    this.groups = {};
    this.stateChildren = { up: [], over: [], down: [], hit: [] };
    for (const st of ["hit", "up", "over", "down"]) {
      const g = svg("g");
      if (st === "hit") { g.setAttribute("opacity", "0"); g.setAttribute("pointer-events", "all"); }
      else g.setAttribute("pointer-events", "none");
      this.groups[st] = g;
      this.el.appendChild(g);
    }
    this.built = new Set();
  }
  get kind() { return "button"; }
  buildState(st) {
    if (this.built.has(st)) return;
    this.built.add(st);
    for (const r of [...this.def.records].filter((r) => r[st]).sort((a, b) => a.depth - b.depth)) {
      const child = this.player.instantiate(this.movie, r.id, { parentForAs: this.parent });
      if (!child) continue;
      child.parent = this;
      child.depth = r.depth;
      child.setMatrix(r.matrix);
      if (r.cxform) child.setColorTransform(r.cxform);
      if (r.filters) child.setBitmapFilters(r.filters);
      if (r.blendMode) child.setBlendMode(r.blendMode);
      this.groups[st].appendChild(child.el);
      this.stateChildren[st].push(child);
      this.player.afterCreate(child, null);
    }
  }
  setState(st) {
    if (st === this.state) return;
    this.state = st;
    this.buildState("hit");
    this.buildState(st);
    for (const s of ["up", "over", "down"]) this.groups[s].style.display = s === st ? "" : "none";
  }
  tick() { for (const c of this.stateChildren[this.state] ?? []) if (c instanceof MovieClip) this.player.tickClip(c); }
  childByName() { return undefined; }
  destroy() {
    for (const list of Object.values(this.stateChildren)) for (const c of list) this.player.unloadTree(c);
    super.destroy();
  }
}

// =====================================================================================
const FMT_KEYS = ["face", "size", "color", "bold", "italic", "underline", "align", "leftMargin", "rightMargin", "indent", "leading", "letterSpacing", "url", "target", "blockIndent", "bullet"];
export class TextField extends DisplayObject {
  constructor(player, movie, charId, def) {
    super(player, movie, charId);
    this.def = def ?? {};
    const d = this.def;
    this.bounds = { ...(d.bounds ?? { xmin: 0, ymin: 0, xmax: 2000, ymax: 2000 }) };
    this.html = !!d.html;
    this.wordWrap = !!d.wordWrap;
    this.multiline = !!d.multiline;
    this.password = !!d.password;
    this.type = d.readOnly === false ? "input" : "dynamic";
    this.selectable = !d.noSelect;
    this.border = !!d.border;
    this.background = !!d.border;
    this.borderColor = 0x000000;
    this.backgroundColor = 0xffffff;
    this.autoSize = d.autoSize ? "left" : "none";
    this.embedFonts = d.useOutlines !== false;
    this.maxChars = d.maxLength ?? null;
    this.variable = d.variable || null;
    this.condenseWhite = false;
    this.styleSheet = undefined;
    this.scroll = 1;
    this.fmt = baseFormat(d, movie.dict);
    if (d.font === undefined) this.fmt.face = null;
    this.newFmt = { ...this.fmt };
    this.bg = svg("rect");
    this.clip = svg("clipPath", { id: `tc${++filterCounter}` });
    this.clipRect = svg("rect");
    this.clip.appendChild(this.clipRect);
    this.content = svg("g", { "clip-path": `url(#${this.clip.id})` });
    this.el.append(this.clip, this.bg, this.content);
    this.paras = [];
    this.setRawText(d.text ?? "", this.html);
  }
  get kind() { return "textfield"; }

  // ----- text model -----
  setRawText(text, asHtml) {
    text = String(text ?? "");
    if (asHtml) {
      if (this.condenseWhite) text = text.replace(/\s+/g, " ");
      this.paras = parseFlashHtml(this.applyStyleSheet(text), { ...this.newFmt });
    } else {
      this.paras = plainParagraphs(text, { ...this.newFmt });
    }
    this.layout();
  }
  applyStyleSheet(html) {
    const ss = this.styleSheet;
    if (!ss) return html;
    // Map CSS classes/tags from TextField.StyleSheet to <font>/<b>/<i> markup.
    return html.replace(/<(span|p|[a-z]+)\b([^>]*)>/gi, (m, tag, attrs) => {
      const cls = /class\s*=\s*["']?([\w-]+)/i.exec(attrs)?.[1];
      const st = ss.styleFor(tag.toLowerCase(), cls);
      if (!st) return m;
      let open = m;
      const f = [];
      if (st.fontFamily) f.push(`face="${st.fontFamily}"`);
      if (st.fontSize) f.push(`size="${parseFloat(st.fontSize)}"`);
      if (st.color) f.push(`color="${st.color}"`);
      if (f.length) open += `<font ${f.join(" ")}>`;
      if (st.fontWeight === "bold") open += "<b>";
      if (st.fontStyle === "italic") open += "<i>";
      return open;
    });
  }
  getText() { return this.paras.map((p) => p.runs.map((r) => r.text).join("")).join("\r"); }
  getHtml() {
    const hex = (c) => "#" + (c ?? [0, 0, 0]).slice(0, 3).map((v) => v.toString(16).padStart(2, "0")).join("").toUpperCase();
    return this.paras.map((p) => `<P ALIGN="${(p.align ?? "left").toUpperCase()}">` + p.runs.map((r) => {
      const f = r.fmt;
      let s = r.text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
      if (f.underline) s = `<U>${s}</U>`;
      if (f.italic) s = `<I>${s}</I>`;
      if (f.bold) s = `<B>${s}</B>`;
      return `<FONT FACE="${f.face ?? ""}" SIZE="${f.size}" COLOR="${hex(f.color)}" LETTERSPACING="${f.letterSpacing ?? 0}" KERNING="0">${s}</FONT>`;
    }).join("") + "</P>").join("");
  }
  /** Apply a format to characters [begin, end) (whole text when omitted). */
  setFormat(fmt, begin = 0, end = Infinity) {
    let pos = 0;
    for (const p of this.paras) {
      const pStart = pos;
      const newRuns = [];
      for (const r of p.runs) {
        const rs = pos, re = pos + r.text.length;
        const a = Math.max(begin, rs), b = Math.min(end, re);
        if (a >= b) newRuns.push(r);
        else {
          if (a > rs) newRuns.push({ text: r.text.slice(0, a - rs), fmt: r.fmt });
          newRuns.push({ text: r.text.slice(a - rs, b - rs), fmt: mergeFmt(r.fmt, fmt) });
          if (b < re) newRuns.push({ text: r.text.slice(b - rs), fmt: r.fmt });
        }
        pos = re;
      }
      p.runs = newRuns;
      const pEnd = pos;
      if (begin <= pEnd && end > pStart || (p.runs.length === 0 && begin <= pStart && end >= pStart)) {
        if (fmt.align != null) p.align = fmt.align;
        if (fmt.leading != null) p.leading = fmt.leading;
        if (fmt.indent != null) p.indent = fmt.indent;
      }
      pos += 1; // paragraph separator
    }
    this.layout();
  }
  formatAt(begin = 0, end = Infinity) {
    let pos = 0;
    const out = {};
    const seen = new Set();
    for (const p of this.paras) {
      for (const r of p.runs) {
        const rs = pos, re = pos + r.text.length;
        if (Math.max(begin, rs) < Math.min(end, re) || (begin === end && begin >= rs && begin <= re)) {
          for (const k of FMT_KEYS) {
            const v = k === "align" || k === "leading" || k === "indent" ? p[k] ?? r.fmt[k] : r.fmt[k];
            if (!seen.has(k)) { out[k] = v; seen.add(k); } else if (JSON.stringify(out[k]) !== JSON.stringify(v)) out[k] = null;
          }
        }
        pos = re;
      }
      pos += 1;
    }
    return seen.size ? out : { ...this.newFmt };
  }

  // ----- layout -----
  layout() {
    const b = this.bounds;
    const field = { bounds: b, wordWrap: this.wordWrap, multiline: this.multiline, leftMargin: this.def.leftMargin, rightMargin: this.def.rightMargin, font: this.def.font, height: this.def.height };
    let paras = this.paras;
    if (this.password) paras = paras.map((p) => ({ ...p, runs: p.runs.map((r) => ({ ...r, text: "*".repeat(r.text.length) })) }));
    const { markup, textWidth, textHeight } = layoutText(field, paras, this.movie.dict, this.movie.glyphs);
    this.textWidth = textWidth; this.textHeight = textHeight;
    if (this.autoSize !== "none") {
      const w = this.wordWrap ? b.xmax - b.xmin : textWidth + 2 * GUTTER, h = textHeight + 2 * GUTTER;
      if (!this.wordWrap) {
        const oldW = b.xmax - b.xmin;
        if (this.autoSize === "center") b.xmin += (oldW - w) / 2;
        else if (this.autoSize === "right") b.xmin += oldW - w;
        b.xmax = b.xmin + w;
      }
      b.ymax = b.ymin + h;
      if (!this.wordWrap && (this.autoSize === "center" || this.autoSize === "right")) {
        // re-layout so alignment uses the new box
        const again = layoutText({ ...field, bounds: b }, paras, this.movie.dict, this.movie.glyphs);
        this.content.innerHTML = this.fixRefs(again.markup);
      } else this.content.innerHTML = this.fixRefs(markup);
    } else this.content.innerHTML = this.fixRefs(markup);
    // scrolling: shift content up by whole lines
    if (this.scroll > 1) this.content.setAttribute("transform", `translate(0 ${-(this.scroll - 1) * this.lineHeight()})`);
    else this.content.removeAttribute("transform");
    for (const [el, attrs] of [[this.clipRect, {}], [this.bg, { fill: this.background ? hexColor(this.backgroundColor) : "none", stroke: this.border ? hexColor(this.borderColor) : "none", "stroke-width": 20 }]]) {
      el.setAttribute("x", b.xmin); el.setAttribute("y", b.ymin); el.setAttribute("width", Math.max(0, b.xmax - b.xmin)); el.setAttribute("height", Math.max(0, b.ymax - b.ymin));
      for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    }
    if (!this.background && !this.border) this.bg.setAttribute("visibility", "hidden"); else this.bg.removeAttribute("visibility");
  }
  lineHeight() { return (this.paras[0]?.runs[0]?.fmt.size ?? this.fmt.size) * 20 * 1.15; }
  fixRefs(markup) { return markup; } // glyph ids are already movie-prefixed
  localBounds() { return { ...this.bounds }; }
  setExtra(name, v) {
    const R = this.player.realm;
    switch (name) {
      case "text": this.setRawText(R.toString(v), false); this.syncVariable(); return true;
      case "htmlText": this.setRawText(R.toString(v), this.html); this.syncVariable(); return true;
      case "html": this.html = R.toBoolean(v); return true;
      case "autoSize": this.autoSize = v === true ? "left" : v === false || v === undefined || v === null ? "none" : R.toString(v).toLowerCase(); this.layout(); return true;
      case "wordWrap": this.wordWrap = R.toBoolean(v); this.layout(); return true;
      case "multiline": this.multiline = R.toBoolean(v); this.layout(); return true;
      case "password": this.password = R.toBoolean(v); this.layout(); return true;
      case "border": this.border = R.toBoolean(v); this.layout(); return true;
      case "background": this.background = R.toBoolean(v); this.layout(); return true;
      case "borderColor": this.borderColor = R.toInt32(v); this.layout(); return true;
      case "backgroundColor": this.backgroundColor = R.toInt32(v); this.layout(); return true;
      case "textColor": { const c = R.toInt32(v); this.setFormat({ color: [(c >> 16) & 255, (c >> 8) & 255, c & 255, 255] }); this.newFmt.color = [(c >> 16) & 255, (c >> 8) & 255, c & 255, 255]; return true; }
      case "embedFonts": this.embedFonts = R.toBoolean(v); this.layout(); return true;
      case "selectable": this.selectable = R.toBoolean(v); return true;
      case "type": this.type = R.toString(v); return true;
      case "maxChars": this.maxChars = v === null ? null : R.toInt32(v); return true;
      case "variable": this.setVariable(v === null || v === undefined ? null : R.toString(v)); return true;
      case "condenseWhite": this.condenseWhite = R.toBoolean(v); return true;
      case "scroll": this.scroll = Math.max(1, R.toInt32(v)); this.layout(); return true;
      case "styleSheet": this.styleSheet = v?.[PRIM] ? v[PRIM] : undefined; this.styleSheetObj = v; return true;
      case "restrict": case "antiAliasType": case "gridFitType": case "sharpness": case "thickness": case "mouseWheelEnabled": case "tabIndex": case "hscroll":
        (this.extra ??= {})[name] = v; return true;
    }
    return false;
  }
  getExtra(name) {
    switch (name) {
      case "text": return this.getText();
      case "htmlText": return this.html ? this.getHtml() : this.getText();
      case "html": return this.html;
      case "length": return this.getText().length;
      case "autoSize": return this.autoSize;
      case "wordWrap": return this.wordWrap;
      case "multiline": return this.multiline;
      case "password": return this.password;
      case "border": return this.border;
      case "background": return this.background;
      case "borderColor": return this.borderColor;
      case "backgroundColor": return this.backgroundColor;
      case "textColor": { const c = this.paras[0]?.runs[0]?.fmt.color ?? this.newFmt.color ?? [0, 0, 0]; return (c[0] << 16) | (c[1] << 8) | c[2]; }
      case "textWidth": return (this.textWidth ?? 0) / 20;
      case "textHeight": return (this.textHeight ?? 0) / 20;
      case "embedFonts": return this.embedFonts;
      case "selectable": return this.selectable;
      case "type": return this.type;
      case "maxChars": return this.maxChars;
      case "variable": return this.variable;
      case "condenseWhite": return this.condenseWhite;
      case "scroll": return this.scroll;
      case "maxscroll": { const lines = Math.max(1, Math.round((this.textHeight ?? 0) / this.lineHeight())); const vis = Math.max(1, Math.floor((this.bounds.ymax - this.bounds.ymin - 2 * GUTTER) / this.lineHeight())); return Math.max(1, lines - vis + 1); }
      case "bottomScroll": return this.scroll + Math.max(1, Math.floor((this.bounds.ymax - this.bounds.ymin - 2 * GUTTER) / this.lineHeight())) - 1;
      case "hscroll": return 0;
      case "maxhscroll": return 0;
      case "styleSheet": return this.styleSheetObj;
    }
    return this.extra?.[name];
  }
  setProp(name, v) {
    const R = this.player.realm;
    if (name === "_width" || name === "_height") {
      const n = R.toNumber(v) * 20; if (Number.isNaN(n)) return;
      if (name === "_width") this.bounds.xmax = this.bounds.xmin + n; else this.bounds.ymax = this.bounds.ymin + n;
      this.layout();
      return;
    }
    super.setProp(name, v);
  }
  // ----- variable binding -----
  setVariable(name) { this.variable = name || null; if (this.variable) this.player.boundFields.add(this); else this.player.boundFields.delete(this); this.lastVar = undefined; }
  /** Timeline that owns the bound variable: buttons have no variables of their own. */
  timeline() {
    let p = this.parent;
    while (p && !(p instanceof MovieClip)) p = p.parent;
    return p;
  }
  varContext() {
    const t = this.timeline();
    return t ? { scope: this.player.avm.targetScope(t), target: t, isFunction: false } : null;
  }
  syncVariable() {
    const ctx = this.variable && this.varContext();
    if (!ctx) return;
    const v = this.getText();
    this.lastVar = v;
    this.player.avm.setVariable(ctx, this.variable, v);
  }
  pollVariable() {
    if (!this.variable || this.removed) return;
    const ctx = this.varContext();
    if (!ctx) return;
    const avm = this.player.avm;
    let v = avm.getVariable(ctx, this.variable);
    if (v === undefined) {
      if (this.lastVar === undefined) { avm.setVariable(ctx, this.variable, this.getText()); this.lastVar = this.getText(); }
      return;
    }
    const s = this.player.realm.toString(v);
    if (s !== this.lastVar) { this.lastVar = s; this.setRawText(s, this.html); }
  }
}
function hexColor(c) { return "#" + (c & 0xffffff).toString(16).padStart(6, "0"); }
function mergeFmt(base, f) {
  const out = { ...base };
  for (const k of FMT_KEYS) if (f[k] !== undefined && f[k] !== null) out[k] = f[k];
  return out;
}

// =====================================================================================
// ActionScript classes for display objects
// =====================================================================================
export function installDisplayClasses(R, player) {
  const G = R.global;
  const nf = (fn, proto) => R.native(fn, proto);
  const self = (t) => t?.[DO];
  const toColor = (v) => { const c = R.toInt32(v); return `#${(c & 0xffffff).toString(16).padStart(6, "0")}`; };

  // ---------------- MovieClip ----------------
  const MCP = Object.create(R.OP);
  const MovieClipCtor = nf(function () {}, MCP);
  R.MCP = MCP;
  const clipArg = (t, v) => R.displayOf(v) ?? (typeof v === "string" ? player.avm.resolveTarget({ target: self(t), scope: player.avm.targetScope(self(t)) }, v) : null);
  R.methods(MCP, {
    play() { self(this)?.play(); },
    stop() { self(this)?.stop(); },
    nextFrame() { self(this)?.nextFrame(); },
    prevFrame() { self(this)?.prevFrame(); },
    gotoAndPlay(f) { const c = self(this); if (!c?.gotoFrame) return; typeof f === "number" || /^\d+$/.test(String(f)) ? c.gotoFrame(R.toNumber(f), false) : c.gotoLabel(R.toString(f), false); },
    gotoAndStop(f) { const c = self(this); if (!c?.gotoFrame) return; typeof f === "number" || /^\d+$/.test(String(f)) ? c.gotoFrame(R.toNumber(f), true) : c.gotoLabel(R.toString(f), true); },
    attachMovie(id, name, depth, init) { const c = self(this); if (!c) return undefined; return player.attachMovie(c, R.toString(id), R.toString(name), R.toInt32(depth), init)?.as; },
    createEmptyMovieClip(name, depth) { const c = self(this); if (!c) return undefined; return player.createEmptyClip(c, R.toString(name), R.toInt32(depth))?.as; },
    createTextField(name, depth, x, y, w, h) { const c = self(this); if (!c) return undefined; return player.createTextField(c, R.toString(name), R.toInt32(depth), R.toNumber(x), R.toNumber(y), R.toNumber(w), R.toNumber(h))?.as; },
    duplicateMovieClip(name, depth, init) { return self(this)?.duplicate?.(R.toString(name), R.toInt32(depth), init)?.as; },
    removeMovieClip() { self(this)?.removeScripted?.(); },
    unloadMovie() { const c = self(this); if (c) player.unloadMovieInto(c); },
    loadMovie(url) { const c = self(this); if (c) player.loadMovieInto(c, R.toString(url)); },
    loadVariables(url) { const c = self(this); if (c) player.loadVariables(c, R.toString(url)); },
    getBytesLoaded() { const c = self(this); return c?.loading ? 0 : 1024; },
    getBytesTotal() { return 1024; },
    getDepth() { return self(this)?.depth; },
    getNextHighestDepth() { const c = self(this); if (!c?.children) return 0; let m = -1; for (const d of c.children.keys()) if (d >= 0 && d < 1048575) m = Math.max(m, d); return m + 1; },
    getInstanceAtDepth(d) { return self(this)?.children?.get(R.toInt32(d))?.as; },
    swapDepths(t) { const c = self(this); if (c) player.swapDepths(c, typeof t === "number" ? t : R.displayOf(t) ?? (typeof t === "string" ? c.parent?.childByName(t) : R.toInt32(t))); },
    getSWFVersion() { return self(this)?.movie?.data.swfVersion ?? 9; },
    getURL(url, win, method) { player.getURL(R.toString(url), win === undefined ? "" : R.toString(win), { target: self(this) }, {}); },
    hitTest(...a) { return player.hitTest(self(this), a); },
    getBounds(t) { return boundsObj(self(this), R.displayOf(t) ?? self(this)); },
    getRect(t) { return boundsObj(self(this), R.displayOf(t) ?? self(this)); },
    localToGlobal(pt) { const c = self(this); if (!c || !R.isObject(pt)) return; const p = apply(c.globalMatrix(), R.toNumber(pt.x) * 20, R.toNumber(pt.y) * 20); pt.x = p.x / 20; pt.y = p.y / 20; },
    globalToLocal(pt) { const c = self(this); if (!c || !R.isObject(pt)) return; const p = apply(invert(c.globalMatrix()), R.toNumber(pt.x) * 20, R.toNumber(pt.y) * 20); pt.x = p.x / 20; pt.y = p.y / 20; },
    startDrag(lock, l, t, r, b) { const c = self(this); if (c) player.startDrag(c, R.toBoolean(lock), l === undefined ? null : { x1: R.toNumber(l), y1: R.toNumber(t), x2: R.toNumber(r), y2: R.toNumber(b) }); },
    stopDrag() { player.stopDrag(); },
    setMask(m) { const c = self(this); if (c) player.setMask(c, R.displayOf(m) ?? null); },
    attachAudio() {}, attachBitmap() {}, getTextSnapshot() { return null; },
    // drawing API
    beginFill(rgb, alpha) { const c = self(this); if (!c?.gfx) return; c.flushFill(); const g = c.gfxState(); if (rgb === undefined) { g.fill = null; return; } g.fill = { fill: toColor(rgb), "fill-opacity": alpha === undefined ? 1 : Math.max(0, Math.min(100, R.toNumber(alpha))) / 100 }; g.fillD = `M${g.x} ${g.y}`; },
    beginGradientFill(type, colors, alphas, ratios, matrix) {
      const c = self(this); if (!c?.gfx) return; c.flushFill(); const g = c.gfxState();
      const id = `gg${++filterCounter}`;
      const stops = Array.from(colors ?? [], (col, i) => `<stop offset="${R.toNumber(ratios?.[i]) / 255}" stop-color="${toColor(col)}" stop-opacity="${(alphas?.[i] === undefined ? 100 : R.toNumber(alphas[i])) / 100}"/>`).join("");
      const m = gradientMatrix(R, matrix);
      const el = document.createElementNS(SVGNS, R.toString(type) === "radial" ? "radialGradient" : "linearGradient");
      el.setAttribute("id", id); el.setAttribute("gradientUnits", "userSpaceOnUse"); el.setAttribute("gradientTransform", matrixAttr(m));
      if (R.toString(type) === "radial") { el.setAttribute("cx", 0); el.setAttribute("cy", 0); el.setAttribute("r", 16384); }
      else { el.setAttribute("x1", -16384); el.setAttribute("x2", 16384); el.setAttribute("y1", 0); el.setAttribute("y2", 0); }
      el.innerHTML = stops;
      c.gfx.appendChild(el);
      g.fill = { fill: `url(#${id})` }; g.fillD = `M${g.x} ${g.y}`;
    },
    lineStyle(th, rgb, alpha, hint, noScale, caps, joints, miter) {
      const c = self(this); if (!c?.gfx) return; c.flushLine(); const g = c.gfxState();
      if (th === undefined || th === null || Number.isNaN(R.toNumber(th))) { g.line = null; g.lineD = ""; return; }
      g.line = { stroke: toColor(rgb ?? 0), "stroke-opacity": alpha === undefined ? 1 : R.toNumber(alpha) / 100, "stroke-width": Math.max(20, R.toNumber(th) * 20), "stroke-linecap": caps === "none" ? "butt" : caps === "square" ? "square" : "round", "stroke-linejoin": joints === "miter" ? "miter" : joints === "bevel" ? "bevel" : "round" };
      if (R.toString(noScale) === "normal" ? false : noScale !== undefined && R.toString(noScale) !== "normal" && R.toString(noScale) !== "undefined") g.line["vector-effect"] = "non-scaling-stroke";
      g.lineD = `M${g.x} ${g.y}`;
    },
    moveTo(x, y) { const c = self(this); if (!c?.gfx) return; const g = c.gfxState(); g.x = R.toNumber(x) * 20; g.y = R.toNumber(y) * 20; if (g.fill) g.fillD += `M${g.x} ${g.y}`; if (g.line) g.lineD += `M${g.x} ${g.y}`; },
    lineTo(x, y) { const c = self(this); if (!c?.gfx) return; const g = c.gfxState(); g.x = R.toNumber(x) * 20; g.y = R.toNumber(y) * 20; if (g.fill) g.fillD += `L${g.x} ${g.y}`; if (g.line) g.lineD += `L${g.x} ${g.y}`; c.scheduleGfx(); },
    curveTo(cx, cy, x, y) { const c = self(this); if (!c?.gfx) return; const g = c.gfxState(); const q = `Q${R.toNumber(cx) * 20} ${R.toNumber(cy) * 20} ${R.toNumber(x) * 20} ${R.toNumber(y) * 20}`; g.x = R.toNumber(x) * 20; g.y = R.toNumber(y) * 20; if (g.fill) g.fillD += q; if (g.line) g.lineD += q; c.scheduleGfx(); },
    endFill() { const c = self(this); if (!c?.gfx) return; c.flushFill(); c.flushLine(); c.gfxState().fill = null; },
    clear() { const c = self(this); if (!c?.gfx) return; c.gfx.replaceChildren(); c.g = null; },
  });
  MovieClip.prototype.scheduleGfx = function () {
    // Lines drawn without endFill still need to appear: flush pending strokes at frame end.
    if (!this.gfxPending) { this.gfxPending = true; player.pendingGfx.add(this); }
  };
  Object.assign(MCP, {});
  defineHidden(MCP, "enabled", true);
  defineHidden(MCP, "useHandCursor", true);
  defineHidden(MCP, "focusEnabled", undefined);
  for (const [name, get, set] of [
    ["filters", (c) => R.newArray((c.asFilters ?? []).slice()), (c, v) => { c.asFilters = Array.isArray(v) ? [...v] : []; c.setBitmapFilters(c.asFilters.map((f) => player.toFilter(f)).filter(Boolean)); }],
    ["blendMode", (c) => BLEND_NAMES[c.blendMode ?? 1] ?? "normal", (c, v) => { const i = typeof v === "number" ? v : BLEND_NAMES.indexOf(R.toString(v)); c.setBlendMode(i < 0 ? 1 : i); }],
    ["cacheAsBitmap", (c) => !!c.cacheAsBitmap, (c, v) => { c.cacheAsBitmap = R.toBoolean(v); }],
    ["scrollRect", (c) => c.scrollRectObj, (c, v) => player.setScrollRect(c, v)],
    ["transform", (c) => player.transformObject(c), () => {}],
  ]) {
    Object.defineProperty(MCP, name, { get() { const c = self(this); return c ? get(c) : undefined; }, set(v) { const c = self(this); if (c) set(c, v); }, enumerable: false, configurable: true });
  }
  defineHidden(G, "MovieClip", MovieClipCtor);

  function boundsObj(c, space) {
    const o = R.newObject();
    if (!c) return o;
    player.flushOrder();
    const b = c.boundsIn(space === c ? c : space);
    const bb = space === c ? c.localBounds() : b;
    Object.assign(o, { xMin: bb.xmin / 20, xMax: bb.xmax / 20, yMin: bb.ymin / 20, yMax: bb.ymax / 20 });
    return o;
  }

  // ---------------- Button ----------------
  const BP = Object.create(R.OP);
  const ButtonCtor = nf(function () {}, BP);
  R.BTP = BP;
  R.methods(BP, { getDepth() { return self(this)?.depth; } });
  defineHidden(BP, "enabled", true);
  defineHidden(BP, "useHandCursor", true);
  defineHidden(G, "Button", ButtonCtor);

  // ---------------- TextField ----------------
  const TP = Object.create(R.OP);
  const TextFieldCtor = nf(function () {}, TP);
  R.TFP = TP;
  const tfToFmt = (tf) => {
    const g = (k) => R.getMember(tf, k);
    const f = {};
    const font = g("font"); if (font !== null && font !== undefined) f.face = R.toString(font);
    const size = g("size"); if (size !== null && size !== undefined) f.size = R.toNumber(size);
    const color = g("color"); if (color !== null && color !== undefined) { const c = R.toInt32(color); f.color = [(c >> 16) & 255, (c >> 8) & 255, c & 255, 255]; }
    for (const k of ["bold", "italic", "underline"]) { const v = g(k); if (v !== null && v !== undefined) f[k] = R.toBoolean(v); }
    const align = g("align"); if (align !== null && align !== undefined) f.align = R.toString(align);
    for (const k of ["leading", "indent", "leftMargin", "rightMargin", "letterSpacing", "blockIndent"]) { const v = g(k); if (v !== null && v !== undefined) f[k] = R.toNumber(v); }
    const url = g("url"); if (url !== null && url !== undefined) f.url = R.toString(url);
    return f;
  };
  const fmtToTf = (f) => {
    const tf = R.construct(G.TextFormat, []);
    tf.font = f.face ?? null; tf.size = f.size ?? null;
    tf.color = f.color ? (f.color[0] << 16) | (f.color[1] << 8) | f.color[2] : null;
    tf.bold = f.bold ?? null; tf.italic = f.italic ?? null; tf.underline = f.underline ?? null;
    tf.align = f.align ?? null; tf.leading = f.leading ?? null; tf.indent = f.indent ?? null;
    tf.leftMargin = f.leftMargin ?? 0; tf.rightMargin = f.rightMargin ?? 0; tf.letterSpacing = f.letterSpacing ?? 0;
    tf.url = f.url ?? ""; tf.target = ""; tf.bullet = false; tf.blockIndent = 0; tf.kerning = false;
    return tf;
  };
  R.methods(TP, {
    setTextFormat(a, b, c) {
      const t = self(this); if (!t) return;
      if (R.isObject(a)) t.setFormat(tfToFmt(a));
      else if (R.isObject(b)) t.setFormat(tfToFmt(b), R.toInt32(a), R.toInt32(a) + 1);
      else if (R.isObject(c)) t.setFormat(tfToFmt(c), R.toInt32(a), R.toInt32(b));
    },
    getTextFormat(a, b) { const t = self(this); if (!t) return undefined; return fmtToTf(a === undefined ? t.formatAt() : t.formatAt(R.toInt32(a), b === undefined ? R.toInt32(a) + 1 : R.toInt32(b))); },
    setNewTextFormat(tf) { const t = self(this); if (t && R.isObject(tf)) t.newFmt = mergeFmt(t.newFmt, tfToFmt(tf)); },
    getNewTextFormat() { const t = self(this); return t ? fmtToTf(t.newFmt) : undefined; },
    replaceSel(s) { const t = self(this); if (t) { t.setRawText(t.getText() + R.toString(s), false); t.syncVariable(); } },
    replaceText(b, e, s) { const t = self(this); if (!t) return; const txt = t.getText(); t.setRawText(txt.slice(0, R.toInt32(b)) + R.toString(s) + txt.slice(R.toInt32(e)), false); t.syncVariable(); },
    getDepth() { return self(this)?.depth; },
    removeTextField() { self(this)?.removeScripted?.(); },
    getFontList() { return R.newArray(player.fontNames()); },
    addListener() { return true; }, removeListener() { return true; },
  });
  // TextField.StyleSheet
  const SSP = Object.create(R.OP);
  const StyleSheet = nf(function () {
    const styles = new Map();
    defineHidden(this, PRIM, {
      styles,
      styleFor(tag, cls) { return (cls && styles.get("." + cls.toLowerCase())) || styles.get(tag) || null; },
    });
  }, SSP);
  R.methods(SSP, {
    setStyle(name, obj) {
      const s = this[PRIM]; if (!s) return;
      if (obj === null || obj === undefined) { s.styles.delete(R.toString(name).toLowerCase()); return; }
      const st = {};
      for (const k in obj) st[k] = R.toString(obj[k]);
      s.styles.set(R.toString(name).toLowerCase(), st);
    },
    getStyle(name) { const st = this[PRIM]?.styles.get(R.toString(name).toLowerCase()); if (!st) return null; const o = R.newObject(); Object.assign(o, st); return o; },
    getStyleNames() { return R.newArray([...(this[PRIM]?.styles.keys() ?? [])]); },
    clear() { this[PRIM]?.styles.clear(); },
    parseCSS(css) {
      const s = this[PRIM]; if (!s) return false;
      for (const m of R.toString(css).matchAll(/([^{]+)\{([^}]*)\}/g)) {
        const st = {};
        for (const decl of m[2].split(";")) { const [k, v] = decl.split(":").map((x) => x?.trim()); if (k && v) st[k.replace(/-([a-z])/g, (_, ch) => ch.toUpperCase())] = v; }
        for (const sel of m[1].split(",")) s.styles.set(sel.trim().toLowerCase(), st);
      }
      return true;
    },
    load(url) { player.fetchText(R.toString(url)).then((t) => { R.callMethod(this, "parseCSS", [t]); R.callMethod(this, "onLoad", [true]); }, () => R.callMethod(this, "onLoad", [false])); return true; },
    transform(st) { return null; },
  });
  defineHidden(TextFieldCtor, "StyleSheet", StyleSheet);
  defineHidden(TextFieldCtor, "getFontList", R.native(() => R.newArray(player.fontNames())));
  defineHidden(G, "TextField", TextFieldCtor);

  // flash.filters / flash.geom (minimal, enough for property round-trips)
  const flash = R.newObject(), filters = R.newObject(), geom = R.newObject();
  const filterClass = (type, fields) => nf(function (...args) { defineHidden(this, PRIM, type); fields.forEach((f, i) => { this[f[0]] = args[i] === undefined ? f[1] : args[i]; }); });
  filters.DropShadowFilter = filterClass("dropShadow", [["distance", 4], ["angle", 45], ["color", 0], ["alpha", 1], ["blurX", 4], ["blurY", 4], ["strength", 1], ["quality", 1], ["inner", false], ["knockout", false], ["hideObject", false]]);
  filters.BlurFilter = filterClass("blur", [["blurX", 4], ["blurY", 4], ["quality", 1]]);
  filters.GlowFilter = filterClass("glow", [["color", 0xff0000], ["alpha", 1], ["blurX", 6], ["blurY", 6], ["strength", 2], ["quality", 1], ["inner", false], ["knockout", false]]);
  filters.BevelFilter = filterClass("bevel", [["distance", 4], ["angle", 45]]);
  filters.ColorMatrixFilter = filterClass("colorMatrix", [["matrix", null]]);
  const Point = nf(function (x, y) { this.x = x === undefined ? 0 : x; this.y = y === undefined ? 0 : y; });
  const Rectangle = nf(function (x, y, w, h) { this.x = x ?? 0; this.y = y ?? 0; this.width = w ?? 0; this.height = h ?? 0; });
  const Matrix = nf(function (a, b, c, d, tx, ty) { this.a = a ?? 1; this.b = b ?? 0; this.c = c ?? 0; this.d = d ?? 1; this.tx = tx ?? 0; this.ty = ty ?? 0; });
  R.methods(Matrix.prototype, {
    createGradientBox(w, h, r, x, y) { const W = R.toNumber(w), H = R.toNumber(h), rot = R.toNumber(r) || 0; this.a = (W / 1638.4) * Math.cos(rot); this.b = (W / 1638.4) * Math.sin(rot); this.c = -(H / 1638.4) * Math.sin(rot); this.d = (H / 1638.4) * Math.cos(rot); this.tx = (R.toNumber(x) || 0) + W / 2; this.ty = (R.toNumber(y) || 0) + H / 2; },
    identity() { Object.assign(this, { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 }); },
  });
  Object.assign(geom, { Point, Rectangle, Matrix, ColorTransform: nf(function (rm, gm, bm, am, ro, go, bo, ao) { Object.assign(this, { redMultiplier: rm ?? 1, greenMultiplier: gm ?? 1, blueMultiplier: bm ?? 1, alphaMultiplier: am ?? 1, redOffset: ro ?? 0, greenOffset: go ?? 0, blueOffset: bo ?? 0, alphaOffset: ao ?? 0 }); }), Transform: nf(function () {}) });
  flash.filters = filters; flash.geom = geom; flash.display = R.newObject(); flash.external = R.newObject();
  flash.display.BitmapData = nf(function (w, h) { this.width = w; this.height = h; });
  const EI = R.newObject(); R.methods(EI, { call() { return undefined; }, addCallback() { return false; } }); EI.available = false; flash.external.ExternalInterface = EI;
  defineHidden(G, "flash", flash);
}

function gradientMatrix(R, m) {
  if (!R.isObject(m)) return { a: 0.1, b: 0, c: 0, d: 0.1, tx: 0, ty: 0 };
  const g = (k) => R.toNumber(R.getMember(m, k));
  if (R.toString(R.getMember(m, "matrixType")) === "box") {
    const w = g("w"), h = g("h"), r = g("r") || 0, x = g("x"), y = g("y");
    return { a: (w / 1638.4) * Math.cos(r) * 1, b: (w / 1638.4) * Math.sin(r), c: -(h / 1638.4) * Math.sin(r), d: (h / 1638.4) * Math.cos(r), tx: (x + w / 2) * 20, ty: (y + h / 2) * 20 };
  }
  if (R.getMember(m, "tx") !== undefined) return { a: g("a"), b: g("b"), c: g("c"), d: g("d"), tx: g("tx") * 20, ty: g("ty") * 20 };
  // 3x3 matrix {a,b,d,e,g,h} mapping the unit gradient square (-1..1 maps to ±819.2 px)
  return { a: g("a") / 819.2, b: g("b") / 819.2, c: g("d") / 819.2, d: g("e") / 819.2, tx: g("g") * 20, ty: g("h") * 20 };
}

// expose MovieClip/TextField/Button helpers needed by the player
export { apply as applyMatrix };
