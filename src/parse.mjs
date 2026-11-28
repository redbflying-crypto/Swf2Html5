// SWF tag parser: turns a .swf file into structured JS objects.
import { readFileSync } from "node:fs";
import zlib from "node:zlib";
import { Reader } from "./reader.mjs";
import { parseActions } from "./avm1.mjs";

export const TAG = {
  End: 0, ShowFrame: 1, DefineShape: 2, PlaceObject: 4, RemoveObject: 5, DefineBits: 6, DefineButton: 7,
  JPEGTables: 8, SetBackgroundColor: 9, DefineFont: 10, DefineText: 11, DoAction: 12, DefineFontInfo: 13,
  DefineSound: 14, StartSound: 15, DefineButtonSound: 17, SoundStreamHead: 18, SoundStreamBlock: 19,
  DefineBitsLossless: 20, DefineBitsJPEG2: 21, DefineShape2: 22, DefineButtonCxform: 23, Protect: 24,
  PlaceObject2: 26, RemoveObject2: 28, DefineShape3: 32, DefineText2: 33, DefineButton2: 34,
  DefineBitsJPEG3: 35, DefineBitsLossless2: 36, DefineEditText: 37, DefineSprite: 39, FrameLabel: 43,
  SoundStreamHead2: 45, DefineMorphShape: 46, DefineFont2: 48, ExportAssets: 56, ImportAssets: 57,
  EnableDebugger: 58, DoInitAction: 59, DefineVideoStream: 60, VideoFrame: 61, DefineFontInfo2: 62,
  EnableDebugger2: 64, ScriptLimits: 65, SetTabIndex: 66, FileAttributes: 69, PlaceObject3: 70,
  ImportAssets2: 71, DefineFontAlignZones: 73, CSMTextSettings: 74, DefineFont3: 75, SymbolClass: 76,
  Metadata: 77, DefineScalingGrid: 78, DoABC: 82, DefineShape4: 83, DefineMorphShape2: 84,
  DefineSceneAndFrameLabelData: 86, DefineBinaryData: 87, DefineFontName: 88, StartSound2: 89,
  DefineBitsJPEG4: 90, DefineFont4: 91,
};
export const TAGNAME = Object.fromEntries(Object.entries(TAG).map(([k, v]) => [v, k]));

/** Parse a .swf file from disk. */
export function loadSwf(path) {
  return parseSwf(readFileSync(path), path);
}

/** Parse SWF bytes (FWS uncompressed or CWS zlib-compressed). */
export function parseSwf(raw, path = "<buffer>") {
  const sig = raw.toString("latin1", 0, 3);
  const version = raw[3];
  let body;
  if (sig === "FWS") body = raw.subarray(8);
  else if (sig === "CWS") body = zlib.inflateSync(raw.subarray(8));
  else if (sig === "ZWS") throw new Error(`LZMA-compressed SWF (ZWS) is not supported yet: ${path}`);
  else throw new Error(`Not a SWF file (signature "${sig}"): ${path}`);
  const r = new Reader(body);
  const frameSize = r.rect();
  const frameRate = r.u16() / 256;
  const frameCount = r.u16();
  const swf = { path, version, frameSize, frameRate, frameCount, dict: new Map(), exports: {}, imports: [],
    initActions: [], bgColor: [255, 255, 255, 255], jpegTables: null, unknownTags: {}, fileAttributes: null, soundStream: null };
  swf.timeline = parseTimeline(swf, r, body.length, frameCount, true);
  return swf;
}

// Parses a sequence of control tags into frames. Each frame = list of display ops + actions.
function parseTimeline(swf, r, end, frameCount, isRoot) {
  const frames = [];
  let cur = newFrame();
  const stream = { head: null, blocks: [] };
  function newFrame() { return { ops: [], actions: [], labels: [], sounds: [] }; }
  while (r.pos < end) {
    const h = r.u16();
    const code = h >> 6;
    let len = h & 63;
    if (len === 63) len = r.u32();
    const start = r.pos;
    const t = new Reader(r.b, start, start + len);
    r.pos = start + len;
    switch (code) {
      case TAG.End: break;
      case TAG.ShowFrame: frames.push(cur); cur = newFrame(); break;
      case TAG.PlaceObject: {
        const id = t.u16(), depth = t.u16(); const matrix = t.matrix();
        const cx = t.pos < t.end ? t.cxform(false) : null;
        cur.ops.push({ op: "place", depth, id, matrix, cxform: cx, move: false });
        break;
      }
      case TAG.PlaceObject2:
      case TAG.PlaceObject3: cur.ops.push(parsePlace(t, code === TAG.PlaceObject3, swf.version)); break;
      case TAG.RemoveObject: { t.u16(); cur.ops.push({ op: "remove", depth: t.u16() }); break; }
      case TAG.RemoveObject2: cur.ops.push({ op: "remove", depth: t.u16() }); break;
      case TAG.DoAction: cur.actions.push(parseActions(t.b, t.pos, t.end)); break;
      case TAG.DoInitAction: { const sid = t.u16(); swf.initActions.push({ spriteId: sid, actions: parseActions(t.b, t.pos, t.end) }); break; }
      case TAG.FrameLabel: cur.labels.push(t.str()); break;
      case TAG.StartSound: { const id = t.u16(); cur.sounds.push({ id, info: soundInfo(t) }); break; }
      case TAG.StartSound2: { const cls = t.str(); cur.sounds.push({ className: cls, info: soundInfo(t) }); break; }
      case TAG.SoundStreamHead:
      case TAG.SoundStreamHead2: {
        t.u8(); const f = t.u8();
        const head = { compression: f >> 4, rate: [5512, 11025, 22050, 44100][(f >> 2) & 3], size16: !!(f & 2), stereo: !!(f & 1), sampleCount: t.u16() };
        if (head.compression === 2 && t.end - t.pos >= 2) head.latencySeek = t.s16();
        stream.head = head; stream.startFrame = frames.length;
        break;
      }
      case TAG.SoundStreamBlock: stream.blocks.push({ frame: frames.length, data: Buffer.from(t.rest()) }); break;
      case TAG.DefineSprite: {
        const id = t.u16(); const fc = t.u16();
        const sub = parseTimeline(swf, t, t.end, fc, false);
        swf.dict.set(id, { type: "sprite", id, frameCount: fc, frames: sub.frames, stream: sub.stream });
        break;
      }
      default: parseDefinition(swf, code, t);
    }
    if (code === TAG.End) break;
  }
  if (cur.ops.length || cur.actions.length || cur.labels.length) frames.push(cur);
  while (frames.length < frameCount) frames.push(newFrame());
  if (isRoot) { swf.soundStream = stream.head ? stream : null; return frames; }
  return { frames, stream: stream.head ? stream : null };
}

function soundInfo(t) {
  t.align();
  t.ub(2);
  const syncStop = t.bit(), syncNoMultiple = t.bit(), hasEnv = t.bit(), hasLoops = t.bit(), hasOut = t.bit(), hasIn = t.bit();
  const i = { syncStop, syncNoMultiple };
  if (hasIn) i.inPoint = t.u32();
  if (hasOut) i.outPoint = t.u32();
  if (hasLoops) i.loops = t.u16();
  if (hasEnv) { const n = t.u8(); i.envelope = []; for (let k = 0; k < n; k++) i.envelope.push({ pos: t.u32(), left: t.u16(), right: t.u16() }); }
  return i;
}

function parsePlace(t, v3, version) {
  const f = t.u8();
  const f2 = v3 ? t.u8() : 0;
  const o = { op: "place", move: !!(f & 1) };
  o.depth = t.u16();
  const hasClassName = !!(f2 & 8), hasImage = !!(f2 & 16);
  if (v3 && (hasClassName || (hasImage && (f & 2)))) o.className = t.str();
  if (f & 2) o.id = t.u16();
  if (f & 4) o.matrix = t.matrix();
  if (f & 8) o.cxform = t.cxform(true);
  if (f & 16) o.ratio = t.u16();
  if (f & 32) o.name = t.str();
  if (f & 64) o.clipDepth = t.u16();
  if (v3) {
    if (f2 & 1) o.filters = parseFilters(t);
    if (f2 & 2) o.blendMode = t.u8();
    if (f2 & 4) o.cacheAsBitmap = t.u8();
    if (f2 & 32) { o.visible = t.u8(); o.bgColor = t.rgba(); }
  }
  if (f & 128) o.clipActions = parseClipActions(t, version);
  return o;
}

function parseFilters(t) {
  const n = t.u8(); const list = [];
  for (let i = 0; i < n; i++) {
    const id = t.u8();
    if (id === 0) { const color = t.rgba(); const blurX = t.fixed(), blurY = t.fixed(), angle = t.fixed(), distance = t.fixed(), strength = t.fixed8(); const fl = t.u8(); list.push({ type: "dropShadow", color, blurX, blurY, angle, distance, strength, inner: !!(fl & 128), knockout: !!(fl & 64), passes: fl & 31 }); }
    else if (id === 1) { const blurX = t.fixed(), blurY = t.fixed(); const fl = t.u8(); list.push({ type: "blur", blurX, blurY, passes: fl >> 3 }); }
    else if (id === 2) { const color = t.rgba(); const blurX = t.fixed(), blurY = t.fixed(), strength = t.fixed8(); const fl = t.u8(); list.push({ type: "glow", color, blurX, blurY, strength, inner: !!(fl & 128), knockout: !!(fl & 64), passes: fl & 31 }); }
    else if (id === 3) { const shadow = t.rgba(), highlight = t.rgba(); const blurX = t.fixed(), blurY = t.fixed(), angle = t.fixed(), distance = t.fixed(), strength = t.fixed8(); const fl = t.u8(); list.push({ type: "bevel", shadow, highlight, blurX, blurY, angle, distance, strength, inner: !!(fl & 128), knockout: !!(fl & 64), onTop: !!(fl & 16), passes: fl & 15 }); }
    else if (id === 4 || id === 7) { const nc = t.u8(); const colors = []; for (let k = 0; k < nc; k++) colors.push(t.rgba()); const ratios = []; for (let k = 0; k < nc; k++) ratios.push(t.u8()); const blurX = t.fixed(), blurY = t.fixed(), angle = t.fixed(), distance = t.fixed(), strength = t.fixed8(); const fl = t.u8(); list.push({ type: id === 4 ? "gradientGlow" : "gradientBevel", colors, ratios, blurX, blurY, angle, distance, strength, inner: !!(fl & 128), knockout: !!(fl & 64), onTop: !!(fl & 16), passes: fl & 15 }); }
    else if (id === 5) { const mx = t.u8(), my = t.u8(); const divisor = t.f32(), bias = t.f32(); const m = []; for (let k = 0; k < mx * my; k++) m.push(t.f32()); const color = t.rgba(); const fl = t.u8(); list.push({ type: "convolution", mx, my, divisor, bias, matrix: m, color, clamp: !!(fl & 2), preserveAlpha: !!(fl & 1) }); }
    else if (id === 6) { const m = []; for (let k = 0; k < 20; k++) m.push(t.f32()); list.push({ type: "colorMatrix", matrix: m }); }
    else { list.push({ type: "unknown", id }); break; }
  }
  return list;
}

export const CLIP_EVENTS = ["keyUp", "keyDown", "mouseUp", "mouseDown", "mouseMove", "unload", "enterFrame", "load",
  "dragOver", "rollOut", "rollOver", "releaseOutside", "release", "press", "initialize", "data",
  null, null, null, null, null, "construct", "keyPress", "dragOut"];
function clipEventNames(bytes) {
  const out = [];
  for (let i = 0; i < 24; i++) { const byte = bytes[i >> 3]; if (byte & (128 >> (i & 7))) out.push(CLIP_EVENTS[i] ?? `bit${i}`); }
  return out;
}
function parseClipActions(t, version) {
  t.u16();
  const wide = version >= 6;
  t.bytes(wide ? 4 : 2);
  const recs = [];
  while (t.pos < t.end) {
    const evb = t.bytes(wide ? 4 : 2);
    if (evb.every((x) => x === 0)) break;
    const size = t.u32();
    const events = clipEventNames(evb);
    let keyCode;
    let s = t.pos;
    if (events.includes("keyPress")) { keyCode = t.u8(); s = t.pos; }
    const endPos = t.pos + size - (keyCode !== undefined ? 1 : 0);
    recs.push({ events, keyCode, actions: parseActions(t.b, s, endPos) });
    t.pos = endPos;
  }
  return recs;
}

// ---------- Shapes ----------
function fillStyleArray(t, shapeVer) {
  let n = t.u8();
  if (n === 0xff && shapeVer >= 2) n = t.u16();
  const a = [];
  for (let i = 0; i < n; i++) a.push(fillStyle(t, shapeVer));
  return a;
}
function gradient(t, shapeVer, focal) {
  t.align();
  const spread = t.ub(2), interp = t.ub(2), n = t.ub(4);
  const stops = [];
  for (let i = 0; i < n; i++) { const ratio = t.u8(); stops.push({ ratio, color: shapeVer >= 3 ? t.rgba() : t.rgb() }); }
  const g = { spread, interp, stops };
  if (focal) g.focal = t.fixed8();
  return g;
}
function fillStyle(t, shapeVer) {
  const type = t.u8();
  if (type === 0) return { type: "solid", color: shapeVer >= 3 ? t.rgba() : t.rgb() };
  if (type === 0x10 || type === 0x12 || type === 0x13) {
    const matrix = t.matrix();
    return { type: type === 0x10 ? "linear" : type === 0x12 ? "radial" : "focal", matrix, gradient: gradient(t, shapeVer, type === 0x13) };
  }
  if (type >= 0x40 && type <= 0x43) {
    const bitmapId = t.u16(); const matrix = t.matrix();
    return { type: "bitmap", bitmapId, matrix, repeat: type === 0x40 || type === 0x42, smooth: type === 0x40 || type === 0x41 };
  }
  throw new Error("Unknown fill style type " + type);
}
function lineStyleArray(t, shapeVer) {
  let n = t.u8();
  if (n === 0xff) n = t.u16();
  const a = [];
  for (let i = 0; i < n; i++) {
    if (shapeVer === 4) {
      const width = t.u16();
      t.align();
      const startCap = t.ub(2), join = t.ub(2), hasFill = t.bit(), noHScale = t.bit(), noVScale = t.bit(), pixelHinting = t.bit();
      t.ub(5); const noClose = t.bit(); const endCap = t.ub(2);
      const ls = { width, startCap, join, endCap, noHScale, noVScale, noClose };
      if (join === 2) ls.miter = t.fixed8();
      if (hasFill) { ls.fill = fillStyle(t, 4); ls.color = ls.fill.type === "solid" ? ls.fill.color : [0, 0, 0, 255]; }
      else ls.color = t.rgba();
      a.push(ls);
    } else a.push({ width: t.u16(), color: shapeVer >= 3 ? t.rgba() : t.rgb() });
  }
  return a;
}
// Reads shape records. Returns list of records: {type:'style',...} | {type:'edge', ...}
export function shapeRecords(t, shapeVer, nFill, nLine, styles) {
  const recs = [];
  t.align();
  for (;;) {
    const isEdge = t.bit();
    if (!isEdge) {
      const newStyles = t.bit(), lineS = t.bit(), fill1 = t.bit(), fill0 = t.bit(), moveTo = t.bit();
      if (!newStyles && !lineS && !fill1 && !fill0 && !moveTo) break;
      const rec = { type: "style" };
      if (moveTo) { const n = t.ub(5); rec.moveTo = [t.sb(n), t.sb(n)]; }
      if (fill0) rec.fill0 = t.ub(nFill);
      if (fill1) rec.fill1 = t.ub(nFill);
      if (lineS) rec.line = t.ub(nLine);
      if (newStyles) {
        rec.newStyles = { fills: fillStyleArray(t, shapeVer), lines: lineStyleArray(t, shapeVer) };
        t.align();
        nFill = t.ub(4); nLine = t.ub(4);
      }
      recs.push(rec);
    } else {
      const straight = t.bit();
      const n = t.ub(4) + 2;
      if (straight) {
        let dx = 0, dy = 0;
        if (t.bit()) { dx = t.sb(n); dy = t.sb(n); }
        else if (t.bit()) dy = t.sb(n); else dx = t.sb(n);
        recs.push({ type: "line", dx, dy });
      } else {
        const cx = t.sb(n), cy = t.sb(n), ax = t.sb(n), ay = t.sb(n);
        recs.push({ type: "curve", cx, cy, ax, ay });
      }
    }
  }
  t.align();
  return recs;
}
function parseShape(t, ver, id) {
  const bounds = t.rect();
  const s = { type: "shape", id, bounds, ver };
  if (ver === 4) { s.edgeBounds = t.rect(); const f = t.u8(); s.nonZero = !!(f & 4); }
  const fills = fillStyleArray(t, ver), lines = lineStyleArray(t, ver);
  t.align();
  const nFill = t.ub(4), nLine = t.ub(4);
  s.fills = fills; s.lines = lines;
  s.records = shapeRecords(t, ver, nFill, nLine);
  return s;
}
function morphFillStyle(t) {
  const type = t.u8();
  if (type === 0) return { type: "solid", color: t.rgba(), color2: t.rgba() };
  if (type === 0x10 || type === 0x12 || type === 0x13) {
    const matrix = t.matrix(), matrix2 = t.matrix();
    const n = t.u8(); const stops = [], stops2 = [];
    for (let i = 0; i < n; i++) { stops.push({ ratio: t.u8(), color: t.rgba() }); stops2.push({ ratio: t.u8(), color: t.rgba() }); }
    return { type: type === 0x10 ? "linear" : "radial", matrix, matrix2, gradient: { spread: 0, interp: 0, stops }, gradient2: { spread: 0, interp: 0, stops: stops2 } };
  }
  if (type >= 0x40 && type <= 0x43) { const bitmapId = t.u16(); return { type: "bitmap", bitmapId, matrix: t.matrix(), matrix2: t.matrix(), repeat: type === 0x40 || type === 0x42, smooth: type === 0x40 || type === 0x41 }; }
  throw new Error("Unknown morph fill " + type);
}
function parseMorph(t, v2, id) {
  const m = { type: "morph", id, bounds: t.rect(), bounds2: t.rect() };
  if (v2) { t.rect(); t.rect(); t.u8(); }
  const offset = t.u32();
  const offBase = t.pos;
  let n = t.u8(); if (n === 0xff) n = t.u16();
  m.fills = []; for (let i = 0; i < n; i++) m.fills.push(morphFillStyle(t));
  n = t.u8(); if (n === 0xff) n = t.u16();
  m.lines = [];
  for (let i = 0; i < n; i++) {
    if (!v2) { m.lines.push({ width: t.u16(), width2: t.u16(), color: t.rgba(), color2: t.rgba() }); continue; }
    const width = t.u16(), width2 = t.u16();
    t.align();
    const startCap = t.ub(2), join = t.ub(2), hasFill = t.bit(); t.ub(3); t.ub(5); const noClose = t.bit(); const endCap = t.ub(2);
    const ls = { width, width2, startCap, join, endCap, noClose };
    if (join === 2) ls.miter = t.fixed8();
    if (hasFill) { const f = morphFillStyle(t); ls.color = f.color ?? [0, 0, 0, 255]; ls.color2 = f.color2 ?? ls.color; ls.fill = f; }
    else { ls.color = t.rgba(); ls.color2 = t.rgba(); }
    m.lines.push(ls);
  }
  t.align();
  let nf = t.ub(4), nl = t.ub(4);
  m.records = shapeRecords(t, 3, nf, nl);
  t.pos = offBase + offset;
  t.align();
  nf = t.ub(4); nl = t.ub(4);
  m.records2 = shapeRecords(t, 3, nf, nl);
  return m;
}

// ---------- Fonts / text ----------
function parseFont23(t, ver) {
  const id = t.u16();
  const flags = t.u8();
  const f = { type: "font", id, ver, hasLayout: !!(flags & 128), wideOffsets: !!(flags & 8), wideCodes: !!(flags & 4), italic: !!(flags & 2), bold: !!(flags & 1) };
  t.u8();
  const nl = t.u8();
  f.name = t.b.toString("utf8", t.pos, t.pos + nl).replace(/\0+$/, ""); t.pos += nl;
  const ng = t.u16();
  const tableStart = t.pos;
  const offsets = [];
  for (let i = 0; i < ng; i++) offsets.push(f.wideOffsets ? t.u32() : t.u16());
  const codeOff = ng ? (f.wideOffsets ? t.u32() : t.u16()) : 0;
  f.glyphs = [];
  for (let i = 0; i < ng; i++) {
    const g = new Reader(t.b, tableStart + offsets[i], tableStart + (i + 1 < ng ? offsets[i + 1] : codeOff));
    const nF = g.ub(4), nL = g.ub(4);
    f.glyphs.push({ records: shapeRecords(g, 1, nF, nL) });
  }
  if (ng) t.pos = tableStart + codeOff;
  f.codes = [];
  for (let i = 0; i < ng; i++) f.codes.push(f.wideCodes ? t.u16() : t.u8());
  if (f.hasLayout) {
    f.ascent = t.u16(); f.descent = t.u16(); f.leading = t.s16();
    f.advances = []; for (let i = 0; i < ng; i++) f.advances.push(t.s16());
    f.glyphBounds = []; for (let i = 0; i < ng; i++) f.glyphBounds.push(t.rect());
    const nk = t.u16(); f.kerning = [];
    for (let i = 0; i < nk; i++) f.kerning.push([f.wideCodes ? t.u16() : t.u8(), f.wideCodes ? t.u16() : t.u8(), t.s16()]);
  }
  f.emSize = ver === 3 ? 20480 : 1024;
  return f;
}
function parseFont1(t) {
  const id = t.u16();
  const first = t.b.readUInt16LE(t.pos);
  const ng = first / 2;
  const base = t.pos;
  const offs = []; for (let i = 0; i < ng; i++) offs.push(t.u16());
  const glyphs = [];
  for (let i = 0; i < ng; i++) {
    const g = new Reader(t.b, base + offs[i], i + 1 < ng ? base + offs[i + 1] : t.end);
    const nF = g.ub(4), nL = g.ub(4);
    glyphs.push({ records: shapeRecords(g, 1, nF, nL) });
  }
  return { type: "font", id, ver: 1, glyphs, codes: [], emSize: 1024, name: "" };
}
function parseText(t, ver, id) {
  const bounds = t.rect(), matrix = t.matrix();
  const gb = t.u8(), ab = t.u8();
  const recs = [];
  let font = null, color = null, height = null, x = 0, y = 0;
  for (;;) {
    t.align();
    const flags = t.u8();
    if (flags === 0) break;
    if (flags & 8) font = t.u16();
    if (flags & 4) color = ver === 2 ? t.rgba() : t.rgb();
    if (flags & 1) x = t.s16();
    if (flags & 2) y = t.s16();
    if (flags & 8) height = t.u16();
    const n = t.u8();
    const glyphs = [];
    for (let i = 0; i < n; i++) glyphs.push([t.ub(gb), t.sb(ab)]);
    recs.push({ font, color, height, x, y, glyphs });
    for (const g of glyphs) x += g[1];
  }
  return { type: "text", id, bounds, matrix, records: recs };
}
function parseEditText(t, id) {
  const e = { type: "edittext", id, bounds: t.rect() };
  const f1 = t.u8(), f2 = t.u8();
  const hasText = f1 & 128; e.wordWrap = !!(f1 & 64); e.multiline = !!(f1 & 32); e.password = !!(f1 & 16); e.readOnly = !!(f1 & 8);
  const hasColor = f1 & 4, hasMax = f1 & 2, hasFont = f1 & 1;
  const hasFontClass = f2 & 128; e.autoSize = !!(f2 & 64); const hasLayout = f2 & 32; e.noSelect = !!(f2 & 16); e.border = !!(f2 & 8); e.wasStatic = !!(f2 & 4); e.html = !!(f2 & 2); e.useOutlines = !!(f2 & 1);
  if (hasFont) e.font = t.u16();
  if (hasFontClass) e.fontClass = t.str();
  if (hasFont || hasFontClass) e.height = t.u16();
  if (hasColor) e.color = t.rgba();
  if (hasMax) e.maxLength = t.u16();
  if (hasLayout) { e.align = ["left", "right", "center", "justify"][t.u8()] ?? "left"; e.leftMargin = t.u16(); e.rightMargin = t.u16(); e.indent = t.u16(); e.leading = t.s16(); }
  e.variable = t.str();
  if (hasText) e.text = t.str();
  return e;
}

// ---------- Buttons ----------
function buttonRecords(t, v2) {
  const recs = [];
  for (;;) {
    const f = t.u8();
    if (f === 0) break;
    const r = { hit: !!(f & 8), down: !!(f & 4), over: !!(f & 2), up: !!(f & 1), id: t.u16(), depth: t.u16(), matrix: t.matrix() };
    if (v2) { r.cxform = t.cxform(true); if (f & 16) r.filters = parseFilters(t); if (f & 32) r.blendMode = t.u8(); }
    recs.push(r);
  }
  return recs;
}
const BTN_CONDS = ["idleToOverDown", "outDownToIdle", "outDownToOverDown", "overDownToOutDown", "overDownToOverUp", "overUpToOverDown", "overUpToIdle", "idleToOverUp"];
function parseButton2(t, id) {
  const flags = t.u8();
  const actOff = t.u16();
  const base = t.pos - 2;
  const b = { type: "button", id, trackAsMenu: !!(flags & 1), records: buttonRecords(t, true), conds: [] };
  if (actOff) {
    let p = base + actOff;
    for (;;) {
      const r = new Reader(t.b, p, t.end);
      const size = r.u16();
      const c1 = r.u8(), c2 = r.u8();
      const conds = BTN_CONDS.filter((_, i) => c1 & (128 >> i));
      if (c2 & 1) conds.push("overDownToIdle");
      const key = c2 >> 1;
      const endPos = size ? p + size : t.end;
      b.conds.push({ conds, key: key || undefined, actions: parseActions(t.b, r.pos, endPos) });
      if (!size) break;
      p += size;
    }
  }
  return b;
}
function parseButton1(t, id) {
  const b = { type: "button", id, records: buttonRecords(t, false), conds: [] };
  b.conds.push({ conds: ["overDownToOverUp"], actions: parseActions(t.b, t.pos, t.end) });
  return b;
}

// ---------- Bitmaps ----------
function stripJpegHeader(d) {
  // Some SWF JPEG streams start with an erroneous EOI+SOI pair.
  if (d[0] === 0xff && d[1] === 0xd9 && d[2] === 0xff && d[3] === 0xd8) return d.subarray(4);
  return d;
}
function fixJpeg(d) {
  // Remove embedded EOI/SOI pairs between table and image segments.
  d = stripJpegHeader(d);
  const out = [];
  let i = 0;
  while (i < d.length) {
    if (i > 2 && d[i] === 0xff && d[i + 1] === 0xd9 && d[i + 2] === 0xff && d[i + 3] === 0xd8) { i += 4; continue; }
    out.push(d[i]); i++;
  }
  return Buffer.from(out);
}
function imageKind(d) {
  if (d[0] === 0x89 && d[1] === 0x50) return "png";
  if (d[0] === 0x47 && d[1] === 0x49) return "gif";
  return "jpeg";
}

function parseDefinition(swf, code, t) {
  const d = swf.dict;
  switch (code) {
    case TAG.SetBackgroundColor: swf.bgColor = t.rgb(); break;
    case TAG.FileAttributes: { const f = t.u8(); swf.fileAttributes = { as3: !!(f & 8), useNetwork: !!(f & 1), hasMetadata: !!(f & 16) }; break; }
    case TAG.DefineShape: { const id = t.u16(); d.set(id, parseShape(t, 1, id)); break; }
    case TAG.DefineShape2: { const id = t.u16(); d.set(id, parseShape(t, 2, id)); break; }
    case TAG.DefineShape3: { const id = t.u16(); d.set(id, parseShape(t, 3, id)); break; }
    case TAG.DefineShape4: { const id = t.u16(); d.set(id, parseShape(t, 4, id)); break; }
    case TAG.DefineMorphShape: { const id = t.u16(); d.set(id, parseMorph(t, false, id)); break; }
    case TAG.DefineMorphShape2: { const id = t.u16(); d.set(id, parseMorph(t, true, id)); break; }
    case TAG.DefineFont: { const f = parseFont1(t); d.set(f.id, f); break; }
    case TAG.DefineFont2: { const f = parseFont23(t, 2); d.set(f.id, f); break; }
    case TAG.DefineFont3: { const f = parseFont23(t, 3); d.set(f.id, f); break; }
    case TAG.DefineFontInfo:
    case TAG.DefineFontInfo2: {
      const id = t.u16(); const nl = t.u8(); const name = t.b.toString("latin1", t.pos, t.pos + nl); t.pos += nl; const fl = t.u8();
      if (code === TAG.DefineFontInfo2) t.u8();
      const f = d.get(id); if (f) { f.name = name; f.italic = !!(fl & 4); f.bold = !!(fl & 2); const wide = !!(fl & 1); f.codes = f.glyphs.map(() => (wide ? t.u16() : t.u8())); }
      break;
    }
    case TAG.DefineFontName: { const id = t.u16(); const name = t.str(); const copy = t.str(); const f = d.get(id); if (f) { f.fullName = name; f.copyright = copy; } break; }
    case TAG.DefineText: { const id = t.u16(); d.set(id, parseText(t, 1, id)); break; }
    case TAG.DefineText2: { const id = t.u16(); d.set(id, parseText(t, 2, id)); break; }
    case TAG.DefineEditText: { const id = t.u16(); d.set(id, parseEditText(t, id)); break; }
    case TAG.DefineButton: { const id = t.u16(); d.set(id, parseButton1(t, id)); break; }
    case TAG.DefineButton2: { const id = t.u16(); d.set(id, parseButton2(t, id)); break; }
    case TAG.DefineButtonSound: { const id = t.u16(); const b = d.get(id); const snd = []; for (let i = 0; i < 4; i++) { const sid = t.u16(); snd.push(sid ? { id: sid, info: soundInfo(t) } : null); } if (b) b.sounds = snd; break; }
    case TAG.DefineButtonCxform: break;
    case TAG.JPEGTables: swf.jpegTables = Buffer.from(t.rest()); break;
    case TAG.DefineBits: {
      const id = t.u16(); let data = Buffer.from(t.rest());
      if (swf.jpegTables && swf.jpegTables.length > 4) {
        let tables = stripJpegHeader(swf.jpegTables);
        if (tables[tables.length - 2] === 0xff && tables[tables.length - 1] === 0xd9) tables = tables.subarray(0, tables.length - 2);
        data = stripJpegHeader(data);
        if (data[0] === 0xff && data[1] === 0xd8) data = data.subarray(2);
        data = Buffer.concat([tables, data]);
      }
      d.set(id, { type: "bitmap", id, format: "jpeg", data: fixJpeg(data) });
      break;
    }
    case TAG.DefineBitsJPEG2: { const id = t.u16(); const data = Buffer.from(t.rest()); const k = imageKind(stripJpegHeader(data)); d.set(id, { type: "bitmap", id, format: k, data: k === "jpeg" ? fixJpeg(data) : stripJpegHeader(data) }); break; }
    case TAG.DefineBitsJPEG3:
    case TAG.DefineBitsJPEG4: {
      const id = t.u16(); const aoff = t.u32(); if (code === TAG.DefineBitsJPEG4) t.u16();
      const img = Buffer.from(t.bytes(aoff)); const alpha = Buffer.from(t.rest()); const k = imageKind(stripJpegHeader(img));
      d.set(id, { type: "bitmap", id, format: k, data: k === "jpeg" ? fixJpeg(img) : stripJpegHeader(img), alphaZ: alpha.length ? alpha : null });
      break;
    }
    case TAG.DefineBitsLossless:
    case TAG.DefineBitsLossless2: {
      const id = t.u16(); const fmt = t.u8(); const w = t.u16(), h = t.u16();
      const ct = fmt === 3 ? t.u8() + 1 : 0;
      d.set(id, { type: "bitmap", id, format: "lossless", alpha: code === TAG.DefineBitsLossless2, bmFormat: fmt, width: w, height: h, colorTableSize: ct, z: Buffer.from(t.rest()) });
      break;
    }
    case TAG.DefineSound: {
      const id = t.u16(); const f = t.u8(); const samples = t.u32();
      d.set(id, { type: "sound", id, format: f >> 4, rate: [5512, 11025, 22050, 44100][(f >> 2) & 3], size16: !!(f & 2), stereo: !!(f & 1), samples, data: Buffer.from(t.rest()) });
      break;
    }
    case TAG.ExportAssets: { const n = t.u16(); for (let i = 0; i < n; i++) { const id = t.u16(); swf.exports[t.str()] = id; } break; }
    case TAG.ImportAssets:
    case TAG.ImportAssets2: { const url = t.str(); if (code === TAG.ImportAssets2) { t.u8(); t.u8(); } const n = t.u16(); for (let i = 0; i < n; i++) { const id = t.u16(); swf.imports.push({ url, id, name: t.str() }); } break; }
    case TAG.DefineScalingGrid: { const id = t.u16(); const ch = d.get(id); if (ch) ch.scale9 = t.rect(); break; }
    case TAG.DefineVideoStream: { const id = t.u16(); d.set(id, { type: "video", id, frames: t.u16(), width: t.u16(), height: t.u16() }); break; }
    case TAG.Protect: case TAG.CSMTextSettings: case TAG.DefineFontAlignZones: case TAG.Metadata: case TAG.EnableDebugger: case TAG.EnableDebugger2: case TAG.ScriptLimits: case TAG.SetTabIndex: break;
    default: swf.unknownTags[TAGNAME[code] ?? code] = (swf.unknownTags[TAGNAME[code] ?? code] || 0) + 1;
  }
}
