// Converts SWF shape records into SVG markup.
//
// Flash stores a shape as a stream of edges; each edge is tagged with the fill style on its
// left (fill0) and right (fill1) side plus a line style. To draw it in SVG we collect, per fill
// style, all edges that border that fill (fill0 edges reversed so every edge runs with the fill
// on its right), then chain them into closed contours. Line styles are emitted as stroke paths
// in drawing order. A record with NewStyles starts a new layer that is drawn on top.
import { num, paint, svgMatrix } from "./util.mjs";

/** Turn records into layers: [{ fills, lines, fillEdges: Map, lineEdges: Map }]. */
export function buildLayers(records, fills, lines) {
  const layers = [];
  let layer = newLayer(fills, lines);
  let x = 0, y = 0, f0 = 0, f1 = 0, ln = 0;
  const add = (e) => {
    if (f0) push(layer.fillEdges, f0, reverseEdge(e));
    if (f1) push(layer.fillEdges, f1, e);
    if (ln) push(layer.lineEdges, ln, e);
  };
  for (const r of records) {
    if (r.type === "style") {
      if (r.newStyles) {
        layers.push(layer);
        layer = newLayer(r.newStyles.fills, r.newStyles.lines);
        f0 = f1 = ln = 0;
      }
      if (r.moveTo) { x = r.moveTo[0]; y = r.moveTo[1]; }
      if (r.fill0 !== undefined) f0 = r.fill0;
      if (r.fill1 !== undefined) f1 = r.fill1;
      if (r.line !== undefined) ln = r.line;
    } else if (r.type === "line") {
      // Morph interpolation yields fractional deltas; rounding to 1/100 twip keeps contour endpoints matchable.
      const nx = r2(x + r.dx), ny = r2(y + r.dy);
      add({ x0: x, y0: y, x1: nx, y1: ny });
      x = nx; y = ny;
    } else {
      const cx = r2(x + r.cx), cy = r2(y + r.cy), ax = r2(cx + r.ax), ay = r2(cy + r.ay);
      add({ x0: x, y0: y, cx, cy, x1: ax, y1: ay });
      x = ax; y = ay;
    }
  }
  layers.push(layer);
  return layers;
}

const r2 = (v) => Math.round(v * 100) / 100;
function newLayer(fills, lines) { return { fills, lines, fillEdges: new Map(), lineEdges: new Map() }; }
function push(map, k, v) { let a = map.get(k); if (!a) map.set(k, (a = [])); a.push(v); }
function reverseEdge(e) {
  return e.cx === undefined ? { x0: e.x1, y0: e.y1, x1: e.x0, y1: e.y0 } : { x0: e.x1, y0: e.y1, cx: e.cx, cy: e.cy, x1: e.x0, y1: e.y0 };
}
const key = (x, y) => `${x},${y}`;
const seg = (e) => (e.cx === undefined ? `L${num(e.x1)} ${num(e.y1)}` : `Q${num(e.cx)} ${num(e.cy)} ${num(e.x1)} ${num(e.y1)}`);

/** Chain fill edges into closed contours and return SVG path data. */
export function fillPathData(edges) {
  const byStart = new Map();
  edges.forEach((e, i) => push(byStart, key(e.x0, e.y0), i));
  const used = new Uint8Array(edges.length);
  let d = "";
  for (let i = 0; i < edges.length; i++) {
    if (used[i]) continue;
    let e = edges[i];
    used[i] = 1;
    const sx = e.x0, sy = e.y0;
    d += `M${num(sx)} ${num(sy)}${seg(e)}`;
    let next = i;
    for (;;) {
      if (e.x1 === sx && e.y1 === sy) { d += "Z"; break; }
      const cands = byStart.get(key(e.x1, e.y1));
      let pick = -1;
      if (cands) {
        // Prefer the edge that followed in the original stream, then any unused one.
        if (next + 1 < edges.length && !used[next + 1] && edges[next + 1].x0 === e.x1 && edges[next + 1].y0 === e.y1) pick = next + 1;
        else for (const c of cands) if (!used[c]) { pick = c; break; }
      }
      if (pick < 0) break; // open contour; SVG closes it implicitly when filling
      used[pick] = 1;
      e = edges[pick];
      next = pick;
      d += seg(e);
    }
  }
  return d;
}

/** Stroke edges in drawing order, joining contiguous runs. */
export function linePathData(edges) {
  let d = "", px = NaN, py = NaN;
  for (const e of edges) {
    if (e.x0 !== px || e.y0 !== py) d += `M${num(e.x0)} ${num(e.y0)}`;
    d += seg(e);
    px = e.x1; py = e.y1;
  }
  return d;
}

/**
 * Rewrite absolute M/L/Q/Z path data as relative m/l/q/z commands with minimal separators.
 * Typically a third smaller for Flash shapes (twip coordinates). Decimals are kept to 1/100.
 */
export function compactPath(d) {
  const toks = d.match(/[MLQZ]|-?\d+(?:\.\d+)?/g);
  if (!toks) return d;
  let out = "", x = 0, y = 0, sx = 0, sy = 0, i = 0;
  const f = (v) => { const r = Math.round(v * 100) / 100; return Object.is(r, -0) ? "0" : String(r); };
  const nums = (arr) => { let s = ""; arr.forEach((v, k) => { const t = f(v); s += (k > 0 && t[0] !== "-" ? " " : "") + t; }); return s; };
  while (i < toks.length) {
    const c = toks[i++];
    if (c === "Z") { out += "z"; x = sx; y = sy; }
    else if (c === "M") { const X = +toks[i++], Y = +toks[i++]; out += "m" + nums([X - x, Y - y]); x = sx = X; y = sy = Y; }
    else if (c === "L") { const X = +toks[i++], Y = +toks[i++]; out += "l" + nums([X - x, Y - y]); x = X; y = Y; }
    else if (c === "Q") { const CX = +toks[i++], CY = +toks[i++], X = +toks[i++], Y = +toks[i++]; out += "q" + nums([CX - x, CY - y, X - x, Y - y]); x = X; y = Y; }
  }
  return out;
}

/** Context passed while rendering: id prefix for defs, bitmap resolver, and `compact` path output. */
export class DefsContext {
  constructor(prefix, resolveBitmap, { compact = false } = {}) {
    this.prefix = prefix;
    this.resolveBitmap = resolveBitmap ?? (() => null);
    this.defs = [];
    this.n = 0;
    this.compact = compact;
  }
  id() { return `${this.prefix}_${this.n++}`; }
  path(d) { return this.compact ? compactPath(d) : d; }
}

const SPREAD = ["pad", "reflect", "repeat"];
function gradientDef(ctx, style) {
  const id = ctx.id();
  const g = style.gradient;
  const stops = g.stops.map((s) => `<stop offset="${num(s.ratio / 255)}" stop-color="${"#" + s.color.slice(0, 3).map((v) => v.toString(16).padStart(2, "0")).join("")}"${s.color[3] !== 255 ? ` stop-opacity="${num(s.color[3] / 255)}"` : ""}/>`).join("");
  const common = `id="${id}" gradientUnits="userSpaceOnUse" gradientTransform="${svgMatrix(style.matrix)}"` +
    (g.spread ? ` spreadMethod="${SPREAD[g.spread] ?? "pad"}"` : "") + (g.interp === 1 ? ` color-interpolation="linearRGB"` : "");
  // Flash gradients are defined over a square from -16384 to 16384 twips (819.2 px) in gradient space.
  if (style.type === "linear") ctx.defs.push(`<linearGradient ${common} x1="-16384" y1="0" x2="16384" y2="0">${stops}</linearGradient>`);
  else {
    const f = style.type === "focal" ? ` fx="${num(g.focal * 16384)}" fy="0"` : "";
    ctx.defs.push(`<radialGradient ${common} cx="0" cy="0" r="16384"${f}>${stops}</radialGradient>`);
  }
  return `url(#${id})`;
}
function bitmapDef(ctx, style) {
  const bm = ctx.resolveBitmap(style.bitmapId);
  if (!bm) return null;
  const id = ctx.id();
  const smooth = style.smooth ? "" : ` image-rendering="pixelated"`;
  let mask = "";
  if (bm.maskHref) {
    // JPEG with separate alpha channel: apply the grayscale alpha as a luminance mask.
    const mid = ctx.id();
    ctx.defs.push(`<mask id="${mid}" maskUnits="userSpaceOnUse" x="0" y="0" width="${bm.width}" height="${bm.height}"><image href="${bm.maskHref}" width="${bm.width}" height="${bm.height}" preserveAspectRatio="none"/></mask>`);
    mask = ` mask="url(#${mid})"`;
  }
  ctx.defs.push(`<pattern id="${id}" patternUnits="userSpaceOnUse" width="${bm.width}" height="${bm.height}" patternTransform="${svgMatrix(style.matrix)}">` +
    `<image href="${bm.href}" width="${bm.width}" height="${bm.height}" preserveAspectRatio="none"${smooth}${mask}/></pattern>`);
  return `url(#${id})`;
}

/** Paint attribute string for a fill style. */
function fillPaint(ctx, style, attr) {
  if (!style) return `${attr}="none"`;
  if (style.type === "solid") return paint(attr, style.color);
  if (style.type === "bitmap") { const u = bitmapDef(ctx, style); return u ? `${attr}="${u}"` : `${attr}="#ff00ff" ${attr}-opacity="0.3"`; }
  return `${attr}="${gradientDef(ctx, style)}"`;
}

const CAPS = ["round", "butt", "square"];
const JOINS = ["round", "bevel", "miter"];
function strokeAttrs(ctx, ls) {
  // Flash draws lines thinner than one pixel as hairlines.
  const width = Math.max(ls.width, 20);
  let s = ls.fill && ls.fill.type !== "solid" ? fillPaint(ctx, ls.fill, "stroke") : paint("stroke", ls.color);
  s += ` stroke-width="${num(width)}"`;
  const cap = CAPS[ls.startCap ?? 0], join = JOINS[ls.join ?? 0];
  if (cap !== "butt") s += ` stroke-linecap="${cap}"`;
  if (join !== "miter") s += ` stroke-linejoin="${join}"`;
  else if (ls.miter) s += ` stroke-miterlimit="${num(ls.miter)}"`;
  if (ls.noHScale && ls.noVScale) s += ` vector-effect="non-scaling-stroke"`;
  return s;
}

/**
 * Render shape records to SVG elements (twip coordinates).
 * @param {object} shape - { records, fills, lines, nonZero? }
 * @param {DefsContext} ctx - collects gradient/pattern defs
 */
export function shapeToSvg(shape, ctx) {
  const rule = shape.nonZero ? "" : ` fill-rule="evenodd"`;
  let out = "";
  for (const layer of buildLayers(shape.records, shape.fills, shape.lines)) {
    for (const [idx, edges] of [...layer.fillEdges].sort((a, b) => a[0] - b[0])) {
      const d = fillPathData(edges);
      if (d) out += `<path d="${ctx.path(d)}" ${fillPaint(ctx, layer.fills[idx - 1], "fill")}${rule}/>`;
    }
    for (const [idx, edges] of [...layer.lineEdges].sort((a, b) => a[0] - b[0])) {
      const ls = layer.lines[idx - 1];
      if (!ls) continue;
      const d = linePathData(edges);
      if (d) out += `<path d="${ctx.path(d)}" fill="none" ${strokeAttrs(ctx, ls)}/>`;
    }
  }
  return out;
}

/** Path data of a font glyph (single implicit fill), in font units. */
export function glyphPathData(records) {
  // Glyph contours are drawn sequentially with one implicit fill, so edges keep stream order;
  // orientation does not matter because glyphs are filled with the even-odd rule.
  const edges = [];
  let x = 0, y = 0;
  for (const r of records) {
    if (r.type === "style") {
      if (r.moveTo) { x = r.moveTo[0]; y = r.moveTo[1]; }
      continue;
    }
    const e = r.type === "line" ? { x0: x, y0: y, x1: x + r.dx, y1: y + r.dy } : { x0: x, y0: y, cx: x + r.cx, cy: y + r.cy, x1: x + r.cx + r.ax, y1: y + r.cy + r.ay };
    edges.push(e);
    x = e.x1; y = e.y1;
  }
  return fillPathData(edges);
}
