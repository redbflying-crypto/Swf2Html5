// Text rendering: font glyphs as SVG paths, static text (DefineText) and a layout engine
// for dynamic/input text fields (DefineEditText, including Flash's HTML subset).
import { glyphPathData } from "./shape.mjs";
import { num, paint, escapeXml, transformAttr } from "./util.mjs";

const codeMaps = new WeakMap();
function codeMap(font) {
  let m = codeMaps.get(font);
  if (!m) { m = new Map(); font.codes.forEach((c, i) => m.set(c, i)); codeMaps.set(font, m); }
  return m;
}
const glyphCache = new WeakMap();
/** Path data for glyph `i` of a font (cached). */
export function glyphD(font, i) {
  let a = glyphCache.get(font);
  if (!a) { a = []; glyphCache.set(font, a); }
  if (a[i] === undefined) {
    const g = font.glyphs[i];
    a[i] = g?.d !== undefined ? g.d : glyphPathData(g?.records ?? []); // fonts loaded from JSON carry path data
  }
  return a[i];
}

/**
 * Registry of glyph <path> defs shared by one SVG document.
 * use(font, index) returns the element id and records the def once;
 * `onNew(id, markup)` lets a live document insert defs as they appear.
 */
export class GlyphRegistry {
  constructor(prefix = "g", onNew = null) { this.prefix = prefix; this.defs = new Map(); this.onNew = onNew; }
  use(font, i) {
    const id = `${this.prefix}${font.id}_${i}`;
    if (!this.defs.has(id)) {
      const m = `<path id="${id}" d="${glyphD(font, i)}" fill-rule="evenodd"/>`;
      this.defs.set(id, m);
      this.onNew?.(id, m);
    }
    return id;
  }
  markup() { return [...this.defs.values()].join(""); }
}

function glyphUse(id, x, y, scale, color) {
  return `<use href="#${id}" transform="translate(${num(x)} ${num(y)}) scale(${num(scale)})" ${paint("fill", color)}/>`;
}

/** DefineText / DefineText2 to SVG. */
export function staticTextToSvg(text, dict, glyphs) {
  let out = "";
  for (const r of text.records) {
    const font = dict.get(r.font);
    if (!font) continue;
    const s = r.height / font.emSize;
    let x = r.x;
    for (const [gi, adv] of r.glyphs) {
      if (font.glyphs[gi]?.records.length > 1) out += glyphUse(glyphs.use(font, gi), x, r.y, s, r.color ?? [0, 0, 0, 255]);
      x += adv;
    }
  }
  return `<g${transformAttr(text.matrix)}>${out}</g>`;
}

// ---------------- Edit text ----------------
const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
function decodeEntities(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e) => {
    if (e[0] === "#") return String.fromCodePoint(e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}
function parseAttrs(s) {
  const a = {};
  for (const m of s.matchAll(/([\w-]+)\s*=\s*("([^"]*)"|'([^']*)'|(\S+))/g)) a[m[1].toLowerCase()] = m[3] ?? m[4] ?? m[5];
  return a;
}
const parseColor = (s, fallback) => {
  const m = /^#?([0-9a-f]{6})$/i.exec(s ?? "");
  if (!m) return fallback;
  const v = parseInt(m[1], 16);
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255, fallback?.[3] ?? 255];
};

/**
 * Parse Flash HTML text into paragraphs: [{ align, indent, leading, runs: [{ text, fmt }] }].
 * Supports p, br, font, b, i, u, a, li, textformat and span; other tags are ignored.
 */
export function parseFlashHtml(html, base) {
  const paras = [];
  let para = null;
  const stack = [{ ...base }];
  const fmt = () => stack[stack.length - 1];
  const openPara = (attrs = {}) => { para = { align: attrs.align ?? fmt().align, indent: fmt().indent, leading: fmt().leading, bullet: false, runs: [] }; paras.push(para); };
  const ensure = () => { if (!para) openPara(); };
  const re = /<(\/?)([a-z]+)([^>]*)>|([^<]+)/gi;
  let m;
  while ((m = re.exec(html))) {
    if (m[4] !== undefined) {
      const txt = decodeEntities(m[4]);
      const parts = txt.split(/\r\n|\r|\n/);
      parts.forEach((p, i) => {
        if (i > 0) openPara();
        ensure();
        if (p) para.runs.push({ text: p, fmt: { ...fmt() } });
      });
      continue;
    }
    const close = m[1] === "/", tag = m[2].toLowerCase(), attrs = parseAttrs(m[3]);
    if (tag === "br") { ensure(); openPara({ align: para.align }); continue; }
    if (tag === "p" || tag === "li") {
      if (close) { para = null; stack.length > 1 && stack.pop(); }
      else { stack.push({ ...fmt(), align: attrs.align ?? fmt().align }); openPara(attrs); if (tag === "li") para.bullet = true; }
      continue;
    }
    if (close) { if (stack.length > 1) stack.pop(); continue; }
    const f = { ...fmt() };
    if (tag === "font") {
      if (attrs.face) f.face = attrs.face;
      if (attrs.size) f.size = /^[+-]/.test(attrs.size) ? f.size + Number(attrs.size) : Number(attrs.size);
      if (attrs.color) f.color = parseColor(attrs.color, f.color);
      if (attrs.letterspacing) f.letterSpacing = Number(attrs.letterspacing) || 0;
    } else if (tag === "b") f.bold = true;
    else if (tag === "i") f.italic = true;
    else if (tag === "u") f.underline = true;
    else if (tag === "textformat") {
      if (attrs.leading) f.leading = Number(attrs.leading);
      if (attrs.indent) f.indent = Number(attrs.indent);
      if (attrs.leftmargin) f.leftMargin = Number(attrs.leftmargin);
      if (attrs.blockindent) f.blockIndent = Number(attrs.blockindent);
    }
    if (tag === "img") continue; // self-closing, unsupported
    stack.push(f);
  }
  return paras.filter((p, i) => p.runs.length || i < paras.length - 1);
}

/** Pick the embedded font for a face name + style, falling back to `fallback`. */
const fontLists = new WeakMap();
export function resolveFont(dict, face, bold, italic, fallback) {
  let fonts = fontLists.get(dict);
  if (!fonts || fonts.size !== dict.size) {
    fonts = [...dict.values()].filter((c) => c.type === "font" && c.glyphs.length);
    fonts.size = dict.size;
    fontLists.set(dict, fonts);
  }
  const norm = (s) => (s ?? "").toLowerCase().replace(/[\s-]+/g, " ").replace(/\s*\(embd\)$/, "").trim();
  const want = norm(face);
  const named = (n) => fonts.filter((f) => norm(f.name) === n || norm(f.fullName) === n);
  let cands = named(want);
  if (bold && !cands.some((f) => f.bold)) cands = cands.concat(named(`${want} bold`));
  if (italic && !cands.some((f) => f.italic)) cands = cands.concat(named(`${want} italic`), named(`${want} bold italic`));
  const score = (f) => (!!f.bold === !!bold ? 2 : 0) + (!!f.italic === !!italic ? 1 : 0) + (f.hasLayout ? 0.5 : 0) + f.glyphs.length / 1e6;
  cands.sort((a, b) => score(b) - score(a));
  return cands[0] ?? fallback;
}


export const GUTTER = 40; // Flash text fields have a 2px inner gutter

/** Default text format of an edit field (sizes in px like ActionScript's TextFormat). */
export function baseFormat(e, dict) {
  const baseFont = dict.get(e.font);
  return {
    face: e.fontClass ?? baseFont?.name, size: (e.height ?? 240) / 20, color: e.color ?? [0, 0, 0, 255],
    bold: !!baseFont?.bold, italic: !!baseFont?.italic, underline: false, align: e.align ?? "left", letterSpacing: 0,
    leading: (e.leading ?? 0) / 20, indent: (e.indent ?? 0) / 20,
  };
}

/** Plain text to paragraphs with one format. */
export function plainParagraphs(text, fmt) {
  return text.split(/\r\n|\r|\n/).map((t) => ({ align: fmt.align, indent: fmt.indent, leading: fmt.leading, runs: t ? [{ text: t, fmt }] : [] }));
}

/**
 * Lay out paragraphs inside a text field.
 * @param {object} f - field geometry: { bounds, wordWrap, multiline, leftMargin, rightMargin, font (default font id) }
 * @param {Array} paras - from parseFlashHtml / plainParagraphs
 * @param {Map} dict - characters incl. fonts
 * @param {GlyphRegistry} glyphs
 * @returns {{ markup: string, textWidth: number, textHeight: number }} sizes in twips
 */
export function layoutText(f, paras, dict, glyphs) {
  const baseFont = dict.get(f.font);
  const b = f.bounds;
  const left = b.xmin + GUTTER + (f.leftMargin ?? 0);
  const width = b.xmax - b.xmin - 2 * GUTTER - (f.leftMargin ?? 0) - (f.rightMargin ?? 0);
  const wrap = f.wordWrap && f.multiline !== false;
  let y = b.ymin + GUTTER, out = "", maxW = 0;
  for (const p of paras) {
    // Split runs into words (keeping trailing spaces) with measured glyphs.
    const tokens = [];
    for (const run of p.runs) {
      const font = resolveFont(dict, run.fmt.face, run.fmt.bold, run.fmt.italic, baseFont);
      if (!font) continue;
      const sizeTw = run.fmt.size * 20, scale = sizeTw / font.emSize, map = codeMap(font);
      for (const w of run.text.match(/\S+\s*|\s+/g) ?? []) {
        const gl = [];
        let wx = 0, trimW = 0; // trimW = width without trailing whitespace
        for (const ch of w) {
          const code = ch.codePointAt(0);
          const gi = map.get(code) ?? (code === 0xa0 || code === 9 ? map.get(32) : undefined);
          const adv = gi !== undefined && font.advances ? font.advances[gi] * scale : sizeTw * (code === 9 ? 2 : 0.5);
          gl.push({ gi, x: wx, ch });
          wx += adv + (run.fmt.letterSpacing ?? 0) * 20;
          if (!/\s/.test(ch)) trimW = wx;
        }
        tokens.push({ gl, w: wx, trimW, font, scale, sizeTw, fmt: run.fmt });
      }
    }
    // Break into lines.
    const lines = [];
    let line = { items: [], w: 0 };
    const firstIndent = (p.indent ?? 0) * 20;
    for (const t of tokens) {
      const avail = width - (lines.length === 0 ? firstIndent : 0);
      if (wrap && line.items.length && line.w + t.trimW > avail) { lines.push(line); line = { items: [], w: 0 }; }
      line.items.push({ t, x: line.w });
      line.w += t.w;
    }
    lines.push(line);
    for (const [li, ln] of lines.entries()) {
      let asc = 0, desc = 0;
      for (const { t } of ln.items) { asc = Math.max(asc, (t.font.ascent ?? t.font.emSize * 0.8) * t.scale); desc = Math.max(desc, (t.font.descent ?? t.font.emSize * 0.2) * t.scale); }
      if (!ln.items.length) {
        const fmtSize = p.runs[0]?.fmt.size ?? (f.height ?? 240) / 20;
        const s = fmtSize * 20 / (baseFont?.emSize ?? 1024);
        asc = (baseFont?.ascent ?? 820) * s; desc = (baseFont?.descent ?? 200) * s;
      }
      const last = ln.items[ln.items.length - 1];
      const lineW = last ? last.x + last.t.trimW : 0;
      const indent = li === 0 ? firstIndent : 0;
      maxW = Math.max(maxW, lineW + indent);
      const ax = p.align === "center" ? (width - indent - lineW) / 2 : p.align === "right" ? width - indent - lineW : 0;
      const baseline = y + asc;
      for (const { t, x } of ln.items) {
        for (const g of t.gl) {
          if (g.gi === undefined || /\s/.test(g.ch)) continue;
          out += glyphUse(glyphs.use(t.font, g.gi), left + indent + ax + x + g.x, baseline, t.scale, t.fmt.color);
        }
        if (t.fmt.underline && t.trimW > 0) {
          out += `<rect x="${num(left + indent + ax + x)}" y="${num(baseline + t.sizeTw * 0.08)}" width="${num(t.trimW)}" height="${num(Math.max(20, t.sizeTw * 0.05))}" ${paint("fill", t.fmt.color)}/>`;
        }
      }
      y = baseline + desc + (p.leading ?? 0) * 20;
    }
  }
  return { markup: out, textWidth: maxW, textHeight: y - (b.ymin + GUTTER) };
}

/** Lay out and render a DefineEditText (initial text or `textOverride`) to SVG. */
export function editTextToSvg(e, dict, glyphs, ctx, textOverride) {
  const base = baseFormat(e, dict);
  let text = textOverride ?? e.text ?? "";
  if (e.password) text = "*".repeat(text.length);
  const paras = e.html ? parseFlashHtml(text, base) : plainParagraphs(text, base);
  const { markup } = layoutText(e, paras, dict, glyphs);
  const b = e.bounds;
  let border = "";
  if (e.border) border = `<rect x="${b.xmin}" y="${b.ymin}" width="${b.xmax - b.xmin}" height="${b.ymax - b.ymin}" fill="#ffffff" stroke="#000000" stroke-width="20"/>`;
  const cid = ctx.id();
  ctx.defs.push(`<clipPath id="${cid}"><rect x="${b.xmin}" y="${b.ymin}" width="${b.xmax - b.xmin}" height="${b.ymax - b.ymin}"/></clipPath>`);
  return `<g data-var="${escapeXml(e.variable ?? "")}">${border}<g clip-path="url(#${cid})">${markup}</g></g>`;
}
