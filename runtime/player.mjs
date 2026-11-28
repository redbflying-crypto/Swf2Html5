// swf2html5 player: loads movie packages built from SWF files and plays them as SVG.
import { Realm, AVM1, DO, PRIM, defineHidden } from "./avm1.mjs";
import { installGlobals } from "./globals.mjs";
import { DisplayObject, MovieClip, Button, TextField, Graphic, Morph, installDisplayClasses, SVGNS, TIMELINE_DEPTH, multiply, invert, applyMatrix } from "./display.mjs";
import { shapeToSvg, DefsContext } from "../src/svg/shape.mjs";
import { morphAt } from "../src/svg/morph.mjs";
import { GlyphRegistry } from "../src/svg/text.mjs";
import { parseActionsBase64 } from "../src/avm1.mjs";

const BUTTON_EVENTS = ["onPress", "onRelease", "onReleaseOutside", "onRollOver", "onRollOut", "onDragOver", "onDragOut"];
const KEYPRESS_CODES = { ArrowLeft: 1, ArrowRight: 2, Home: 3, End: 4, Insert: 5, Delete: 6, Backspace: 8, Enter: 13, ArrowUp: 14, ArrowDown: 15, PageUp: 16, PageDown: 17, Tab: 18, Escape: 19 };

// ---------------------------------------------------------------------------------
class Movie {
  constructor(player, url, data) {
    this.player = player;
    this.url = url;
    this.base = url.slice(0, url.lastIndexOf("/") + 1);
    this.data = data;
    this.prefix = `m${player.movieCount++}_`;
    this.dict = new Map();
    for (const [id, c] of Object.entries(data.chars)) this.dict.set(Number(id), c);
    this.defined = new Set();
    this.glyphs = new GlyphRegistry(`${this.prefix}g`, (id, markup) => player.addDefs(markup));
    this.linkageById = new Map();
    for (const [name, id] of Object.entries(data.exports ?? {})) if (!this.linkageById.has(id)) this.linkageById.set(id, name);
    this.initDone = false;
  }
  fix(markup) {
    return markup.replace(/(\bid="|url\(#|href="#)/g, `$1${this.prefix}`).split("$BASE$").join(this.base);
  }
  /** Action block i, decoded from base64 bytecode on first use (format 2) or stored decoded (format 1). */
  block(i) {
    const b = this.data.blocks[i];
    if (typeof b !== "string") return b;
    this.decoded ??= new Map();
    let d = this.decoded.get(i);
    if (!d) { d = parseActionsBase64(b); this.decoded.set(i, d); }
    return d;
  }
  ensureChar(id) {
    const key = `${this.prefix}c${id}`;
    if (!this.defined.has(key)) {
      this.defined.add(key);
      const def = this.dict.get(id);
      if (def.type === "text") {
        for (const [fid, list] of Object.entries(this.data.textGlyphs ?? {})) {
          const font = this.dict.get(Number(fid));
          if (font) for (const gi of list) this.glyphs.use(font, gi);
        }
      }
      this.player.addDefs(`<g id="${key}">${this.fix(def.svg ?? "")}</g>`);
    }
    return key;
  }
  ensureMorph(id, ratio) {
    const key = `${this.prefix}mo${id}_${ratio}`;
    if (!this.defined.has(key)) {
      this.defined.add(key);
      const def = this.dict.get(id);
      const ctx = new DefsContext(`${key}d`, (bid) => {
        const b = this.dict.get(bid);
        return b && b.type === "bitmap" ? { href: this.fix(b.href), width: b.width, height: b.height } : null;
      });
      const body = shapeToSvg(morphAt(def, ratio), ctx);
      this.player.addDefs(`<g id="${key}">${ctx.defs.join("")}${body}</g>`);
    }
    return key;
  }
}

// ---------------------------------------------------------------------------------
class Sounds {
  constructor(player) { this.player = player; this.playing = new Set(); this.streams = new Map(); this.linkageSounds = new Map(); this.targetVolume = new Map(); }
  audio(url, loops = 0, offset = 0, volume = 100) {
    const a = new Audio(url);
    a.volume = Math.max(0, Math.min(1, volume / 100));
    let left = Math.max(0, loops - 1);
    a.addEventListener("ended", () => { if (left-- > 0) { a.currentTime = 0; a.play().catch(() => {}); } else { this.playing.delete(a); a.onDone?.(); } });
    if (offset) a.currentTime = offset;
    a.play().catch(() => this.player.needsAudioUnlock());
    this.playing.add(a);
    return a;
  }
  startTag(clip, s) {
    const def = clip.movie.dict.get(s.id);
    if (!def || def.type !== "sound") return;
    const url = clip.movie.fix(def.href);
    if (s.info?.syncStop) { for (const a of [...this.playing]) if (a.dataset_url === url) { a.pause(); this.playing.delete(a); } return; }
    if (s.info?.syncNoMultiple && [...this.playing].some((a) => a.dataset_url === url)) return;
    const a = this.audio(url, s.info?.loops ?? 1);
    a.dataset_url = url;
  }
  streamDef(clip) {
    if (clip.isRoot) return clip.movie.data.stream;
    const def = clip.movie.dict.get(clip.charId);
    return def?.stream;
  }
  streamFrame(clip, n, resume = false) {
    const st = this.streamDef(clip);
    if (!st) return;
    const startFrame = st.startFrame + 1;
    let s = this.streams.get(clip);
    if (n < startFrame) { if (s) s.audio.pause(); return; }
    if (!clip.playing && !resume) return;
    const t = (n - startFrame) / this.player.frameRate;
    if (!s) { s = { audio: new Audio(clip.movie.fix(st.href)) }; this.streams.set(clip, s); }
    const a = s.audio;
    if (a.paused || Math.abs(a.currentTime - t) > 0.25) {
      try { a.currentTime = t; } catch {}
      a.play().catch(() => this.player.needsAudioUnlock());
    }
  }
  stopStream(clip) { this.streams.get(clip)?.audio.pause(); }
  forget(clip) { const s = this.streams.get(clip); if (s) { s.audio.pause(); this.streams.delete(clip); } }
  stopAll() {
    for (const a of this.playing) a.pause();
    this.playing.clear();
    for (const s of this.streams.values()) s.audio.pause();
    for (const h of this.linkageSounds.values()) h.stop();
  }
  handle(url, linkage) {
    const self = this;
    const h = {
      url, audio: null, volume: 100, loaded: false, duration: 0, onComplete: null, onLoad: null,
      get position() { return h.audio ? h.audio.currentTime : 0; },
      play(offset = 0, loops = 0) {
        h.stop();
        h.audio = self.audio(url, Math.max(1, loops), offset, h.volume);
        h.audio.onDone = () => h.onComplete?.();
        h.audio.addEventListener("loadedmetadata", () => { h.duration = h.audio.duration; });
      },
      stop() { if (h.audio) { h.audio.pause(); self.playing.delete(h.audio); h.audio = null; } },
      set vol(v) { h.volume = v; if (h.audio) h.audio.volume = Math.max(0, Math.min(1, v / 100)); },
    };
    Object.defineProperty(h, "volume", { get: () => h._v ?? 100, set: (v) => { h._v = v; if (h.audio) h.audio.volume = Math.max(0, Math.min(1, v / 100)); } });
    if (linkage) this.linkageSounds.set(linkage, h);
    return h;
  }
  fromLinkage(name, target) {
    const movies = [target?.movie, ...this.player.moviesByUrl.values()].filter(Boolean);
    for (const m of movies) {
      const id = m.data.exports?.[name];
      const def = id !== undefined ? m.dict.get(id) : null;
      if (def?.type === "sound") { const h = this.handle(m.fix(def.href), name); h.loaded = true; return h; }
    }
    return null;
  }
  fromUrl(url) {
    const h = this.handle(this.player.resolveUrl(url));
    const probe = new Audio(h.url);
    probe.preload = "metadata";
    probe.addEventListener("loadedmetadata", () => { h.loaded = true; h.duration = probe.duration; h.onLoad?.(true); });
    probe.addEventListener("error", () => h.onLoad?.(false));
    return h;
  }
  stopLinkage(name) { this.linkageSounds.get(name)?.stop(); }
  setTargetVolume() { /* global volume per clip is not modelled */ }
}

// ---------------------------------------------------------------------------------
export class Player {
  constructor(container, { debug = false } = {}) {
    this.container = container;
    this.debug = debug;
    this.movieCount = 0;
    this.moviesByUrl = new Map();
    this.fontCache = new Map();
    this.levels = new Map();
    this.classRegistry = new Map();
    this.queueList = [];
    this.dirtyClips = new Set();
    this.boundFields = new Set();
    this.pendingGfx = new Set();
    this.masks = new Set();
    this.tickCount = 0;
    this.frameRate = 12;
    this.stageWidth = 550; this.stageHeight = 400;
    this.mouse = { x: 0, y: 0, down: false };
    this.keys = { down: new Set(), lastCode: 0, lastAscii: 0 };
    this.hover = null; this.pressed = null;
    this.sounds = new Sounds(this);

    // SVG stage
    this.svg = document.createElementNS(SVGNS, "svg");
    this.svg.setAttribute("preserveAspectRatio", "xMidYMid meet");
    this.svg.setAttribute("tabindex", "0");
    this.svg.classList.add("swf2html5-svg");
    this.defsEl = document.createElementNS(SVGNS, "defs");
    this.defsEl.innerHTML = `<filter id="solidwhite" x="-10%" y="-10%" width="120%" height="120%" color-interpolation-filters="sRGB"><feColorMatrix type="matrix" values="0 0 0 0 1 0 0 0 0 1 0 0 0 0 1 0 0 0 255 0"/></filter>`;
    this.bgRect = document.createElementNS(SVGNS, "rect");
    this.levelsEl = document.createElementNS(SVGNS, "g");
    this.svg.append(this.defsEl, this.bgRect, this.levelsEl);
    container.appendChild(this.svg);

    // ActionScript VM
    this.realm = new Realm(this);
    this.avm = new AVM1(this.realm, this);
    installGlobals(this.realm, this);
    installDisplayClasses(this.realm, this);
    this.installInput();
  }

  // ---------------- loading ----------------
  /**
   * Absolute URL for a path used by the movie. Flash on Windows ignored upper/lower case in file
   * names; case-sensitive web servers don't. With the build's file list (swf2html5/files.json),
   * a path that only matches when case is ignored is corrected to the real file name.
   */
  resolveUrl(url) {
    const u = new URL(url, document.baseURI);
    const idx = this.fileIndex;
    if (idx && u.origin === idx.root.origin && u.pathname.startsWith(idx.root.pathname)) {
      const rel = decodeURIComponent(u.pathname.slice(idx.root.pathname.length));
      if (!idx.exact.has(rel)) {
        const actual = idx.lower.get(rel.toLowerCase());
        if (actual) {
          if (this.debug) console.info(`[swf2html5] case corrected: ${rel} -> ${actual}`);
          u.pathname = idx.root.pathname + actual.split("/").map(encodeURIComponent).join("/");
        }
      }
    }
    return u.href;
  }
  /** Call an event handler (onLoad, onUnload…) only if the object defines it, without debug warnings. */
  callOptional(obj, name, args = []) {
    if (typeof this.realm.getMember(obj, name) === "function") return this.realm.callMethod(obj, name, args);
    return undefined;
  }
  /** Load swf2html5/files.json (written by the build) for case-insensitive path lookups. Optional. */
  async loadFileIndex() {
    try {
      const root = new URL("../../", import.meta.url); // site root: <root>/swf2html5/runtime/player.mjs
      const r = await fetch(new URL("swf2html5/files.json", root));
      if (!r.ok) return;
      const files = await r.json();
      this.fileIndex = { root, exact: new Set(files), lower: new Map(files.map((f) => [f.toLowerCase(), f])) };
    } catch { /* no index: paths are used as written */ }
  }
  movieUrl(url) { return this.resolveUrl(url.replace(/\.swf(\?.*)?$/i, ".movie.json")); }
  async fetchText(url) {
    const r = await fetch(this.resolveUrl(url));
    if (!r.ok) throw new Error(`${r.status} ${url}`);
    return r.text();
  }
  async loadMovieData(url) {
    if (this.moviesByUrl.has(url)) return this.moviesByUrl.get(url);
    const r = await fetch(url);
    if (!r.ok) throw new Error(`HTTP ${r.status} loading ${url}`);
    const data = await r.json();
    if (data.format !== "swf2html5-movie") throw new Error(`${url} is not a swf2html5 movie package`);
    const movie = new Movie(this, url, data);
    // Fonts (shared JSON files, cached across movies).
    await Promise.all(Object.entries(data.fonts ?? {}).map(async ([id, meta]) => {
      const furl = new URL(meta.file, url).href;
      let p = this.fontCache.get(furl);
      if (!p) { p = fetch(furl).then((x) => x.json()); this.fontCache.set(furl, p); }
      const f = await p;
      movie.dict.set(Number(id), {
        type: "font", id: Number(id), name: f.name, fullName: f.fullName, bold: f.bold, italic: f.italic, emSize: f.emSize,
        ascent: f.ascent ?? undefined, descent: f.descent ?? undefined, leading: f.leading ?? undefined, hasLayout: f.glyphs.some((g) => g.advance !== null),
        codes: f.glyphs.map((g) => g.code), advances: f.glyphs.some((g) => g.advance !== null) ? f.glyphs.map((g) => g.advance ?? 0) : undefined,
        glyphs: f.glyphs.map((g) => ({ d: g.d })), linkage: Object.entries(data.exports ?? {}).find(([, v]) => v === Number(id))?.[0],
      });
    }));
    if (data.initActions) {
      // Shared by many movies: fetch and decode each bundle once.
      const iurl = new URL(data.initActions, url).href;
      this.initCache ??= new Map();
      let p = this.initCache.get(iurl);
      if (!p) {
        p = fetch(iurl).then((r2) => r2.json()).then((list) => list.map((ia) => ({ spriteId: ia.spriteId, actions: typeof ia.actions === "string" ? parseActionsBase64(ia.actions) : ia.actions })));
        this.initCache.set(iurl, p);
      }
      movie.initActions = await p;
    }
    this.moviesByUrl.set(url, movie);
    return movie;
  }

  /** Load the main movie into level 0 and start playback. */
  async load(url, { flashVars = null } = {}) {
    if (!this.fileIndex) await this.loadFileIndex();
    await this.loadMovieNum(url, 0, flashVars);
    this.start();
  }

  /** flashVars: string "a=1&b=2" or object, set on the root timeline before its first frame (like FlashVars). */
  async loadMovieNum(url, level, flashVars = null) {
    const abs = this.movieUrl(url);
    const movie = await this.loadMovieData(abs);
    const old = this.levels.get(level);
    if (old) this.unloadTree(old);
    if (level === 0) {
      this.stageWidth = movie.data.width; this.stageHeight = movie.data.height;
      this.frameRate = movie.data.frameRate || 12;
      this.svg.setAttribute("viewBox", `0 0 ${movie.data.width * 20} ${movie.data.height * 20}`);
      const bg = movie.data.background ?? [255, 255, 255, 255];
      Object.entries({ x: 0, y: 0, width: movie.data.width * 20, height: movie.data.height * 20, fill: `rgb(${bg[0]},${bg[1]},${bg[2]})` }).forEach(([k, v]) => this.bgRect.setAttribute(k, v));
      this.svg.style.background = `rgb(${bg[0]},${bg[1]},${bg[2]})`;
      this.mainMovie = movie;
    }
    const root = new MovieClip(this, movie, null, movie.data.timeline, movie.data.frameCount);
    root.isRoot = true;
    root.level = level;
    root.initAs(this.realm.MCP);
    if (flashVars) {
      const entries = typeof flashVars === "string" ? [...new URLSearchParams(flashVars)] : Object.entries(flashVars);
      for (const [k, v] of entries) root.as[k] = String(v);
    }
    this.levels.set(level, root);
    const ordered = [...this.levels.entries()].sort((a, b) => a[0] - b[0]);
    for (const [, r] of ordered) this.levelsEl.appendChild(r.el);
    this.runInitActions(movie, root);
    this.afterCreate(root, null);
    this.afterScript();
    return root;
  }
  runInitActions(movie, root) {
    for (const ia of movie.initActions ?? []) this.avm.runBlock(ia.actions, root);
  }

  /** loadMovie() into an existing clip: the clip becomes the root of the loaded movie. */
  loadMovieInto(clip, url) {
    if (!url) { this.unloadMovieInto(clip); return; }
    if (clip.isRoot && !clip.parent) { this.loadMovieNum(url, clip.level ?? 0).catch((e) => console.error(e)); return; }
    const token = (clip.loadToken = (clip.loadToken ?? 0) + 1);
    clip.loading = true;
    if (/\.(jpe?g|png|gif)(\?.*)?$/i.test(url)) {
      this.clearClip(clip);
      const img = document.createElementNS(SVGNS, "image");
      img.setAttribute("href", this.resolveUrl(url));
      const probe = new Image();
      probe.onload = () => { if (clip.loadToken !== token) return; img.setAttribute("width", probe.naturalWidth * 20); img.setAttribute("height", probe.naturalHeight * 20); clip.loading = false; clip.el.appendChild(img); this.callOptional(clip.as, "onLoad"); this.afterScript(); };
      probe.onerror = () => { clip.loading = false; };
      probe.src = this.resolveUrl(url);
      return;
    }
    this.loadMovieData(this.movieUrl(url)).then((movie) => {
      if (clip.loadToken !== token || clip.removed) return;
      this.clearClip(clip);
      clip.loading = false;
      clip.movie = movie;
      clip.frames = movie.data.timeline;
      clip.totalFrames = Math.max(1, movie.data.frameCount);
      clip.labels = new Map();
      clip.frames.forEach((f, i) => f.labels?.forEach((l) => clip.labels.set(l.toLowerCase(), i + 1)));
      clip.currentFrame = 0;
      clip.playing = true;
      clip.isRoot = true;
      clip.charId = null;
      clip.clipActions = null;
      // A loaded movie gets a fresh ActionScript object.
      const old = clip.as;
      // The previous content's AS object dies: functions defined by the old movie keep running
      // (e.g. stale Key listeners) but no longer reach the clip, as in Flash Player.
      if (old) delete old[DO];
      clip.initAs(this.realm.MCP);
      for (const k of ["_lockroot"]) if (old && Object.hasOwn(old, k)) clip.as[k] = old[k];
      this.runInitActions(movie, clip);
      this.afterCreate(clip, null);
      this.afterScript();
    }).catch((e) => { clip.loading = false; console.error("loadMovie failed:", url, e); });
  }
  clearClip(clip) {
    for (const d of [...clip.children.keys()]) clip.removeChildAt(d);
    clip.gfx.replaceChildren();
    clip.g = null;
    for (const n of [...clip.el.childNodes]) if (n !== clip.gfx) n.remove();
    this.sounds.forget(clip);
  }
  unloadMovieInto(clip) {
    if (clip.isRoot && !clip.parent) { this.unloadTree(clip); this.levels.delete(clip.level); return; }
    this.clearClip(clip);
    clip.frames = []; clip.totalFrames = 1; clip.currentFrame = 1; clip.playing = false;
  }
  loadVariables(clip, url) {
    this.fetchText(url).then((t) => {
      for (const part of t.split("&")) { if (!part) continue; const [k, v = ""] = part.split("="); try { this.realm.setMember(clip.as, decodeURIComponent(k.replace(/\+/g, " ")), decodeURIComponent(v.replace(/\+/g, " "))); } catch {} }
      clip.clipEvent?.("data");
      this.realm.callMethod(clip.as, "onData", []);
      this.afterScript();
    }).catch((e) => console.warn("loadVariables failed:", url, e));
  }

  level(n) { return this.levels.get(n); }
  root() { return this.levels.get(0); }
  movieKey() { const u = this.mainMovie?.url ?? location.href; return new URL(u).pathname; }

  // ---------------- display object creation ----------------
  instantiate(movie, charId) {
    const def = movie.dict.get(charId);
    if (!def) { if (this.debug) console.warn("missing character", charId); return null; }
    switch (def.type) {
      case "shape": case "text": case "bitmap": case "video": return new Graphic(this, movie, charId, def);
      case "morph": return new Morph(this, movie, charId, def);
      case "sprite": {
        const c = new MovieClip(this, movie, charId, def.frames, def.frameCount);
        return c;
      }
      case "button": { const b = new Button(this, movie, charId, def); b.initAs(this.realm.BTP); return b; }
      case "edittext": { const t = new TextField(this, movie, charId, def); t.initAs(this.realm.TFP); return t; }
      default: return null;
    }
  }
  classFor(movie, charId) {
    const name = movie.linkageById.get(charId);
    return name ? this.classRegistry.get(name) : undefined;
  }
  registerClass(name, ctor) { if (ctor === null || ctor === undefined) this.classRegistry.delete(name); else this.classRegistry.set(name, ctor); }

  placeTimelineChild(parent, place, depth) {
    const child = this.instantiate(parent.movie, place.id);
    if (!child) return null;
    child.name = place.name ?? (child instanceof MovieClip || child instanceof Button || child instanceof TextField ? `instance${++this.instanceSeq || (this.instanceSeq = 1)}` : "");
    child.placedAt = parent.currentFrame + 1;
    if (child instanceof MovieClip) child.clipActions = place.clipActions ?? null;
    child.applyPlace(place, true);
    parent.addChild(child, depth);
    this.afterCreate(child, place);
    return child;
  }

  /** Finish creating a display object: AS object, construct/constructor, first frame, load events. */
  afterCreate(child, place, initObj) {
    const R = this.realm;
    child.bornTick = this.tickCount;
    if (child instanceof MovieClip) {
      const ctor = child.charId !== null && child.charId !== undefined ? this.classFor(child.movie, child.charId) : undefined;
      if (!child.as) child.initAs(ctor && R.isObject(ctor.prototype) ? ctor.prototype : R.MCP);
      if (ctor) { defineHidden(child.as, "__constructor__", ctor); }
      if (R.isObject(initObj)) for (const k in initObj) R.setMember(child.as, k, initObj[k]);
      child.clipEvent("initialize", true);
      child.clipEvent("construct", true);
      // First frame: builds children so the constructor can reach them.
      if (child.currentFrame === 0) { child.seek(1); }
      if (ctor) { try { R.call(ctor, child.as, [], ctor.prototype); } catch (e) { this.avm.report(e, child); } }
      child.clipEvent("load");
      this.queueFn(() => { if (!child.removed) this.callOptional(child.as, "onLoad"); }, child, true);
      child.enterFrameScripts(1);
    } else if (child instanceof Button) {
      child.setState("up");
    } else if (child instanceof TextField) {
      if (child.variable) { this.boundFields.add(child); child.pollVariable(); }
    }
  }

  attachMovie(parent, linkage, name, depth, initObj) {
    let movie = parent.movie, id = movie.data.exports?.[linkage];
    if (id === undefined) for (const m of this.moviesByUrl.values()) { if (m.data.exports?.[linkage] !== undefined) { movie = m; id = m.data.exports[linkage]; break; } }
    if (id === undefined) { if (this.debug) console.warn("attachMovie: no symbol", linkage); return null; }
    const child = this.instantiate(movie, id);
    if (!child) return null;
    child.name = name;
    child.dynamic = true;
    parent.addChild(child, depth);
    this.afterCreate(child, null, initObj);
    return child;
  }
  createEmptyClip(parent, name, depth) {
    const c = new MovieClip(this, parent.movie, null, [], 1);
    c.name = name; c.dynamic = true;
    c.initAs(this.realm.MCP);
    parent.addChild(c, depth);
    this.afterCreate(c, null);
    return c;
  }
  createTextField(parent, name, depth, x, y, w, h) {
    const fonts = [...parent.movie.dict.values()].filter((d) => d.type === "font");
    const font = fonts.find((f) => /^arial$/i.test(f.name) && !f.bold && !f.italic) ?? fonts.find((f) => /arial/i.test(f.name)) ?? fonts[0];
    const t = new TextField(this, parent.movie, null, { bounds: { xmin: 0, ymin: 0, xmax: w * 20, ymax: h * 20 }, font: font?.id, height: 240, color: [0, 0, 0, 255], readOnly: true, useOutlines: false, text: "" });
    t.name = name; t.dynamic = true;
    t.initAs(this.realm.TFP);
    t.setMatrix({ a: 1, b: 0, c: 0, d: 1, tx: x * 20, ty: y * 20 });
    parent.addChild(t, depth);
    this.afterCreate(t, null);
    return t;
  }
  swapDepths(c, target) {
    const p = c.parent;
    if (!p?.children) return;
    let other, depth;
    if (target instanceof DisplayObject) { if (target.parent !== p) return; other = target; depth = target.depth; }
    else { depth = this.realm.toInt32(target); other = p.children.get(depth); }
    const oldDepth = c.depth;
    p.children.delete(oldDepth);
    if (other) { p.children.delete(depth); other.depth = oldDepth; p.children.set(oldDepth, other); other.dynamic = true; }
    c.depth = depth; c.dynamic = true;
    p.children.set(depth, c);
    p.markOrder();
  }
  /** Remove a display object (and children) with unload events. */
  unloadTree(c) {
    if (c.removed) return;
    if (c instanceof MovieClip) {
      for (const k of [...c.children.values()]) this.unloadTree(k);
      c.clipEvent("unload", true);
      try { this.callOptional(c.as, "onUnload"); } catch (e) { this.avm.report(e, c); }
      this.sounds.forget(c);
    }
    if (c.maskTarget) this.setMask(c.maskTarget, null);
    this.boundFields.delete(c);
    if (this.hover === c) this.hover = null;
    if (this.pressed === c) this.pressed = null;
    c.destroy();
  }

  // ---------------- action queue / frame loop ----------------
  queue(clip, block) { if (block) this.queueList.push({ clip, block }); }
  queueFn(fn, clip, priority) { if (priority) this.queueList.push({ fn, clip }); else this.queueList.push({ fn, clip }); }
  runQueue() {
    let guard = 0;
    while (this.queueList.length) {
      if (++guard > 100000) { console.error("action queue overflow"); this.queueList.length = 0; break; }
      const item = this.queueList.shift();
      if (item.clip?.removed && !item.fn) continue;
      if (item.fn) { try { item.fn(); } catch (e) { this.avm.report(e, item.clip); } }
      else this.avm.runBlock(item.block, item.clip);
    }
  }
  tickClip(clip) {
    if (clip.removed) return;
    if (clip.bornTick !== this.tickCount) {
      clip.clipEvent("enterFrame");
      const R = this.realm;
      const oef = R.getMember(clip.as, "onEnterFrame");
      if (typeof oef === "function") this.queueFn(() => { if (!clip.removed) R.call(oef, clip.as, []); }, clip);
      clip.advance();
    }
    for (const c of [...clip.children.values()]) {
      if (c instanceof MovieClip) this.tickClip(c);
      else if (c instanceof Button) c.tick();
    }
  }
  tick() {
    this.tickCount++;
    for (const r of [...this.levels.values()]) this.tickClip(r);
    this.afterScript();
  }
  afterScript() {
    this.runQueue();
    for (const f of this.boundFields) f.pollVariable();
    this.runQueue();
    this.flushOrder();
    for (const c of this.pendingGfx) { c.gfxPending = false; if (!c.removed && c.g) { c.flushLine(); if (c.g.fill && c.g.fillD.length > 12) { c.flushFill(); c.g.fillD = `M${c.g.x} ${c.g.y}`; } } }
    this.pendingGfx.clear();
    this.updateMasks();
  }
  flushOrder() { for (const c of this.dirtyClips) if (!c.removed) c.flushOrder(); this.dirtyClips.clear(); }
  requestRender() { this.flushOrder(); }
  safely(fn) { try { fn(); } catch (e) { console.error(e); } }
  start() {
    if (this.running) return;
    this.running = true;
    let last = performance.now(), acc = 0;
    const step = (now) => {
      if (!this.running) return;
      const interval = 1000 / this.frameRate;
      acc += Math.min(now - last, 250);
      last = now;
      let n = 0;
      while (acc >= interval && n < 4) { acc -= interval; n++; this.safely(() => this.tick()); }
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }
  stopPlayer() { this.running = false; }
  trace(s) { console.log("%c[trace]", "color:#08f", s); }
  stopAllSounds() { this.sounds.stopAll(); }
  needsAudioUnlock() {
    if (this.audioBanner || this.audioUnlocked) return;
    const b = document.createElement("button");
    b.className = "swf2html5-audio";
    b.textContent = "🔊 Click to enable sound";
    b.onclick = () => { this.audioUnlocked = true; b.remove(); for (const s of this.sounds.streams.values()) s.audio.play().catch(() => {}); };
    this.container.appendChild(b);
    this.audioBanner = b;
  }

  // ---------------- input ----------------
  stagePoint(ev) {
    const m = this.svg.getScreenCTM();
    if (!m) return { x: 0, y: 0 };
    const p = new DOMPoint(ev.clientX, ev.clientY).matrixTransform(m.inverse());
    return { x: p.x / 20, y: p.y / 20 };
  }
  interactiveAt(target) {
    let el = target;
    while (el && el !== this.svg && !el.__do) el = el.parentNode;
    let d = el?.__do;
    const R = this.realm;
    for (; d; d = d.parent) {
      if (d.removed || !d.visible) continue;
      if (d instanceof Button) { if (R.toBoolean(R.getMember(d.as, "enabled"))) return d; continue; }
      if (d instanceof MovieClip && d.as) {
        const hitFor = d.hitAreaFor;
        if (hitFor) return hitFor;
        if (BUTTON_EVENTS.some((n) => typeof R.getMember(d.as, n) === "function") && R.toBoolean(R.getMember(d.as, "enabled"))) return d;
      }
    }
    return null;
  }
  /** Topmost interactive object under a client point; non-interactive content above it does not block (as in Flash). */
  interactiveAtPoint(cx, cy) {
    for (const el of document.elementsFromPoint(cx, cy)) {
      if (!this.svg.contains(el) || el === this.svg) continue;
      const d = this.interactiveAt(el);
      if (d) return d;
    }
    return null;
  }
  buttonEvent(d, cond, method) {
    const R = this.realm;
    if (d instanceof Button) {
      for (const c of d.def.conds) if (c.conds.includes(cond)) this.queue(d.parent, d.movie.block(c.block));
      const snd = d.def.sounds?.[{ overUpToIdle: 0, idleToOverUp: 1, overUpToOverDown: 2, overDownToOverUp: 3 }[cond]];
      if (snd) this.sounds.startTag(d, snd);
    }
    if (method && d.as) { const fn = R.getMember(d.as, method); if (typeof fn === "function") this.queueFn(() => R.call(fn, d.as, []), d); }
    if (d instanceof MovieClip && !d.removed) {
      const label = { idleToOverUp: "_over", overUpToIdle: "_up", overUpToOverDown: "_down", overDownToOverUp: "_over", outDownToIdle: "_up" }[cond];
      if (label && d.labels.has(label)) d.gotoLabel(label, true);
    }
  }
  setButtonState(d, st) { if (d instanceof Button) d.setState(st); }
  installInput() {
    const svgEl = this.svg;
    const R = this.realm;
    const broadcastMouse = (name) => {
      R.broadcastTo(R.global.Mouse, `on${name}`);
      const ev = name.charAt(0).toLowerCase() + name.slice(1);
      const visit = (c) => {
        if (c.removed) return;
        c.clipEvent?.(ev);
        if (c.as && c instanceof MovieClip && typeof R.getMember(c.as, `on${name}`) === "function") this.queueFn(() => R.callMethod(c.as, `on${name}`, []), c);
        if (c.children) for (const k of c.children.values()) visit(k);
      };
      for (const r of this.levels.values()) visit(r);
    };
    svgEl.addEventListener("pointermove", (ev) => {
      const p = this.stagePoint(ev);
      this.mouse.x = p.x; this.mouse.y = p.y;
      if (this.drag) this.updateDrag();
      const t = this.interactiveAtPoint(ev.clientX, ev.clientY);
      if (this.pressed) {
        const over = t === this.pressed;
        if (over !== this.pressedOver) {
          this.pressedOver = over;
          this.setButtonState(this.pressed, over ? "down" : "over");
          this.buttonEvent(this.pressed, over ? "outDownToOverDown" : "overDownToOutDown", over ? "onDragOver" : "onDragOut");
        }
      } else if (t !== this.hover) {
        if (this.hover && !this.hover.removed) { this.setButtonState(this.hover, "up"); this.buttonEvent(this.hover, "overUpToIdle", "onRollOut"); }
        this.hover = t;
        if (t) { this.setButtonState(t, "over"); this.buttonEvent(t, "idleToOverUp", "onRollOver"); }
      }
      svgEl.style.cursor = this.cursorHidden ? "none" : (this.pressed ?? this.hover) && R.toBoolean(R.getMember((this.pressed ?? this.hover).as, "useHandCursor")) ? "pointer" : "default";
      broadcastMouse("MouseMove");
      this.afterScript();
    });
    svgEl.addEventListener("pointerdown", (ev) => {
      svgEl.focus({ preventScroll: true });
      if (!this.audioUnlocked) { this.audioUnlocked = true; this.audioBanner?.remove(); for (const s of this.sounds.streams.values()) if (!s.audio.paused) s.audio.play().catch(() => {}); }
      const p = this.stagePoint(ev);
      this.mouse.x = p.x; this.mouse.y = p.y; this.mouse.down = true;
      const t = this.interactiveAtPoint(ev.clientX, ev.clientY);
      if (t) {
        this.pressed = t; this.pressedOver = true;
        svgEl.setPointerCapture?.(ev.pointerId);
        this.setButtonState(t, "down");
        this.buttonEvent(t, "overUpToOverDown", "onPress");
      }
      broadcastMouse("MouseDown");
      this.afterScript();
    });
    svgEl.addEventListener("pointerup", (ev) => {
      this.mouse.down = false;
      const p = this.pressed;
      if (p) {
        const t = this.interactiveAtPoint(ev.clientX, ev.clientY);
        this.pressed = null;
        if (t === p) { this.setButtonState(p, "over"); this.buttonEvent(p, "overDownToOverUp", "onRelease"); this.hover = p; }
        else { this.setButtonState(p, "up"); this.buttonEvent(p, "outDownToIdle", "onReleaseOutside"); this.hover = null; }
      }
      broadcastMouse("MouseUp");
      this.afterScript();
    });
    svgEl.addEventListener("pointerleave", () => {
      if (this.hover && !this.pressed) { this.setButtonState(this.hover, "up"); this.buttonEvent(this.hover, "overUpToIdle", "onRollOut"); this.hover = null; this.afterScript(); }
    });
    svgEl.addEventListener("contextmenu", (ev) => ev.preventDefault());
    const keyEvent = (down, ev) => {
      if (ev.target instanceof HTMLInputElement || ev.target instanceof HTMLTextAreaElement) return;
      const code = ev.keyCode || 0;
      if (down) { this.keys.down.add(code); this.keys.lastCode = code; this.keys.lastAscii = ev.key.length === 1 ? ev.key.charCodeAt(0) : code === 13 ? 13 : code === 8 ? 8 : code === 27 ? 27 : 0; }
      else this.keys.down.delete(code);
      R.broadcastTo(R.global.Key, down ? "onKeyDown" : "onKeyUp");
      const visit = (c) => {
        if (c.removed) return;
        c.clipEvent?.(down ? "keyDown" : "keyUp");
        if (down && c.clipActions) for (const ca of c.clipActions) if (ca.events.includes("keyPress") && ca.keyCode === (KEYPRESS_CODES[ev.key] ?? this.keys.lastAscii)) this.queue(c, c.movie.block(ca.block));
        if (down && c instanceof Button) for (const cd of c.def.conds) if (cd.key && cd.key === (KEYPRESS_CODES[ev.key] ?? this.keys.lastAscii)) this.queue(c.parent, c.movie.block(cd.block));
        if (c.children) for (const k of c.children.values()) visit(k);
        if (c instanceof Button) for (const list of Object.values(c.stateChildren)) for (const k of list) visit(k);
      };
      for (const r of this.levels.values()) visit(r);
      if ([32, 37, 38, 39, 40, 33, 34, 8].includes(code) && document.activeElement === svgEl) ev.preventDefault();
      this.afterScript();
    };
    addEventListener("keydown", (ev) => keyEvent(true, ev));
    addEventListener("keyup", (ev) => keyEvent(false, ev));
    addEventListener("resize", () => { R.broadcastTo(R.global.Stage, "onResize"); this.afterScript(); });
  }
  setCursorHidden(h) { this.cursorHidden = h; this.svg.style.cursor = h ? "none" : "default"; }

  // ---------------- drag / masks / hit tests ----------------
  startDrag(clip, lock, rect) {
    const p = clip.parent;
    const local = p ? applyMatrix(invert(p.globalMatrix()), this.mouse.x * 20, this.mouse.y * 20) : { x: this.mouse.x * 20, y: this.mouse.y * 20 };
    this.drag = { clip, rect, dx: lock ? 0 : clip.matrix.tx - local.x, dy: lock ? 0 : clip.matrix.ty - local.y };
    this.updateDrag();
  }
  stopDrag() {
    if (this.drag) {
      // _droptarget: topmost clip under the mouse other than the dragged one
      const c = this.drag.clip;
      c.el.style.pointerEvents = "none";
      const r = this.svg.getBoundingClientRect();
      const m = this.svg.getScreenCTM();
      const pt = m ? new DOMPoint(this.mouse.x * 20, this.mouse.y * 20).matrixTransform(m) : { x: r.left, y: r.top };
      let el = document.elementFromPoint(pt.x, pt.y);
      c.el.style.pointerEvents = "";
      while (el && el !== this.svg && !(el.__do instanceof MovieClip)) el = el.parentNode;
      this.dropTarget = el?.__do ?? null;
    }
    this.drag = null;
  }
  updateDrag() {
    const { clip, rect, dx, dy } = this.drag;
    if (clip.removed) { this.drag = null; return; }
    const p = clip.parent;
    const local = p ? applyMatrix(invert(p.globalMatrix()), this.mouse.x * 20, this.mouse.y * 20) : { x: this.mouse.x * 20, y: this.mouse.y * 20 };
    let x = local.x + dx, y = local.y + dy;
    if (rect) { x = Math.max(rect.x1 * 20, Math.min(rect.x2 * 20, x)); y = Math.max(rect.y1 * 20, Math.min(rect.y2 * 20, y)); }
    clip.scripted = true;
    clip.setMatrix({ ...clip.matrix, tx: x, ty: y });
  }
  setMask(clip, maskClip) {
    if (clip.maskBy) {
      const m = clip.maskBy;
      m.maskTarget = null;
      clip.maskEl?.remove();
      clip.el.removeAttribute("mask");
      m.parent?.markOrder();
      this.masks.delete(clip);
      clip.maskBy = null;
    }
    if (!maskClip) return;
    clip.maskBy = maskClip;
    maskClip.maskTarget = clip;
    const id = `sm${(this.maskSeq = (this.maskSeq ?? 0) + 1)}`;
    const mask = document.createElementNS(SVGNS, "mask");
    mask.setAttribute("id", id);
    mask.setAttribute("maskUnits", "userSpaceOnUse");
    Object.entries({ x: -1e6, y: -1e6, width: 2e6, height: 2e6 }).forEach(([k, v]) => mask.setAttribute(k, v));
    const holder = document.createElementNS(SVGNS, "g");
    holder.setAttribute("filter", "url(#solidwhite)");
    mask.appendChild(holder);
    clip.maskEl = mask;
    clip.maskHolder = holder;
    clip.parent?.el.appendChild(mask);
    holder.appendChild(maskClip.el);
    clip.el.setAttribute("mask", `url(#${id})`);
    this.masks.add(clip);
    this.updateMasks();
  }
  updateMasks() {
    for (const c of this.masks) {
      const m = c.maskBy;
      if (!m || m.removed || c.removed) { this.setMask(c, null); this.masks.delete(c); continue; }
      if (m.el.parentNode !== c.maskHolder) c.maskHolder.appendChild(m.el);
      if (c.maskEl.parentNode !== c.parent?.el) c.parent?.el.appendChild(c.maskEl);
      // Express the mask's parent space in the masked clip's parent space.
      const rel = multiply(invert(c.parent ? c.parent.globalMatrix() : { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 }), m.parent ? m.parent.globalMatrix() : { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 });
      c.maskHolder.setAttribute("transform", `matrix(${rel.a} ${rel.b} ${rel.c} ${rel.d} ${rel.tx} ${rel.ty})`);
    }
  }
  setScrollRect(c, v) { c.scrollRectObj = v; }
  transformObject(c) { const o = this.realm.newObject(); o.matrix = this.realm.newObject(); Object.assign(o.matrix, { a: c.matrix.a, b: c.matrix.b, c: c.matrix.c, d: c.matrix.d, tx: c.matrix.tx / 20, ty: c.matrix.ty / 20 }); return o; }
  toFilter(f) {
    const R = this.realm;
    if (!R.isObject(f)) return null;
    const type = f[PRIM];
    const g = (k, d) => { const v = R.getMember(f, k); return v === undefined ? d : R.toNumber(v); };
    const color = (k, a) => { const c = R.toInt32(R.getMember(f, k)); return [(c >> 16) & 255, (c >> 8) & 255, c & 255, Math.round(g(a, 1) * 255)]; };
    if (type === "blur") return { type, blurX: g("blurX", 4), blurY: g("blurY", 4) };
    if (type === "dropShadow") return { type, blurX: g("blurX", 4), blurY: g("blurY", 4), color: color("color", "alpha"), angle: (g("angle", 45) * Math.PI) / 180, distance: g("distance", 4), strength: g("strength", 1), knockout: R.toBoolean(R.getMember(f, "knockout")) };
    if (type === "glow") return { type, blurX: g("blurX", 6), blurY: g("blurY", 6), color: color("color", "alpha"), strength: g("strength", 2), knockout: R.toBoolean(R.getMember(f, "knockout")) };
    return null;
  }
  hitTest(clip, args) {
    if (!clip) return false;
    const R = this.realm;
    this.flushOrder();
    if (args.length === 1 || R.isObject(args[0])) {
      const other = R.displayOf(args[0]) ?? (typeof args[0] === "string" ? this.avm.resolveTarget({ target: clip, scope: this.avm.targetScope(clip) }, args[0]) : null);
      if (!other) return false;
      const a = clip.boundsIn(null), b = other.boundsIn(null);
      return !(a.empty || b.empty) && a.xmin <= b.xmax && b.xmin <= a.xmax && a.ymin <= b.ymax && b.ymin <= a.ymax;
    }
    const x = R.toNumber(args[0]) * 20, y = R.toNumber(args[1]) * 20;
    if (R.toBoolean(args[2])) {
      const m = this.svg.getScreenCTM();
      if (!m) return false;
      const pt = new DOMPoint(x, y).matrixTransform(m);
      for (const el of document.elementsFromPoint(pt.x, pt.y)) if (clip.el.contains(el)) return true;
      return false;
    }
    const b = clip.boundsIn(null);
    return !b.empty && x >= b.xmin && x <= b.xmax && y >= b.ymin && y <= b.ymax;
  }
  measureText(tf, text) {
    const R = this.realm;
    const size = R.toNumber(R.getMember(tf, "size")) || 12;
    return { width: text.length * size * 0.55, height: size * 1.15, ascent: size * 0.9, descent: size * 0.25 };
  }
  fontNames() {
    const s = new Set();
    for (const m of this.moviesByUrl.values()) for (const d of m.dict.values()) if (d.type === "font") s.add(d.name);
    return [...s];
  }
  getURL(url, target, ctx, flags) {
    const R = this.realm;
    const t = R.isObject(target) ? target : target === undefined || target === null ? "" : R.toString(target);
    if (/^fscommand:/i.test(url)) { this.fscommand(url.slice(10), R.toString(t)); return; }
    if (flags.loadVariables) {
      const clip = R.displayOf(t) ?? this.avm.resolveTarget(ctx, t);
      if (clip) this.loadVariables(clip, url);
      return;
    }
    const lv = typeof t === "string" ? /^_level(\d+)$/.exec(t) : null;
    if (lv) {
      if (!url) { const l = this.levels.get(Number(lv[1])); if (l) { this.unloadTree(l); this.levels.delete(Number(lv[1])); } }
      else this.loadMovieNum(url, Number(lv[1])).catch((e) => console.error("loadMovieNum failed:", url, e));
      return;
    }
    if (flags.loadTarget) {
      const clip = R.displayOf(t) ?? this.avm.resolveTarget(ctx, t);
      if (clip) this.loadMovieInto(clip, url);
      return;
    }
    if (/^javascript:/i.test(url)) { console.warn("[getURL] javascript: URLs are ignored", url); return; }
    if (!url) return;
    const win = typeof t === "string" && t ? t : "_self";
    window.open(this.resolveUrl(url), win === "_self" || win === "_top" || win === "_parent" ? "_blank" : win, "noopener");
  }
  fscommand(cmd, args) {
    if (this.debug) console.log("[fscommand]", cmd, args);
    if (/^quit$/i.test(cmd)) { this.stopPlayer(); this.stopAllSounds(); this.container.classList.add("swf2html5-quit"); }
    this.onFsCommand?.(cmd, args);
  }
  addDefs(markup) { this.defsEl.insertAdjacentHTML("beforeend", markup); }
}

// Methods implemented on display objects that need player context.
DisplayObject.prototype.removeScripted = function () {
  if (this.parent?.children && (this.depth >= 0 || this.dynamic)) this.parent.removeChildAt(this.depth);
};
MovieClip.prototype.duplicate = function (name, depth, initObj) {
  const p = this.parent;
  if (!p?.children) return null;
  const pl = this.player;
  let c;
  if (this.charId !== null && this.charId !== undefined) c = pl.instantiate(this.movie, this.charId);
  else { c = new MovieClip(pl, this.movie, null, [], 1); c.initAs(pl.realm.MCP); }
  if (!c) return null;
  c.name = name; c.dynamic = true;
  c.clipActions = this.clipActions;
  c.setMatrix(this.matrix);
  if (this.cxform) c.setColorTransform(this.cxform);
  p.addChild(c, depth);
  pl.afterCreate(c, null, initObj);
  return c;
};
