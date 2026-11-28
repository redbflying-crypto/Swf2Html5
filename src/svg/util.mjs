// Shared SVG helpers: colors, matrices, escaping, number formatting.

/** Format a number compactly (max 4 decimals, no trailing zeros). */
export function num(v) {
  if (Number.isInteger(v)) return String(v);
  const s = v.toFixed(4);
  return s.replace(/\.?0+$/, "") || "0";
}

export function hex(c) {
  return "#" + c.slice(0, 3).map((v) => v.toString(16).padStart(2, "0")).join("");
}

/** SVG paint attributes for an RGBA color, e.g. fill="#ff0000" fill-opacity="0.5". */
export function paint(attr, c) {
  let s = `${attr}="${hex(c)}"`;
  if (c[3] !== 255) s += ` ${attr}-opacity="${num(c[3] / 255)}"`;
  return s;
}

export const IDENTITY = Object.freeze({ a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 });

export function isIdentity(m) {
  return !m || (m.a === 1 && m.b === 0 && m.c === 0 && m.d === 1 && m.tx === 0 && m.ty === 0);
}

/** SWF MATRIX to SVG matrix(): x' = a*x + c*y + tx, y' = b*x + d*y + ty. */
export function svgMatrix(m) {
  return `matrix(${num(m.a)} ${num(m.b)} ${num(m.c)} ${num(m.d)} ${num(m.tx)} ${num(m.ty)})`;
}

export function transformAttr(m) {
  return isIdentity(m) ? "" : ` transform="${svgMatrix(m)}"`;
}

/** Concatenate: result applies `inner` first, then `outer`. */
export function multiply(outer, inner) {
  return {
    a: outer.a * inner.a + outer.c * inner.b,
    b: outer.b * inner.a + outer.d * inner.b,
    c: outer.a * inner.c + outer.c * inner.d,
    d: outer.b * inner.c + outer.d * inner.d,
    tx: outer.a * inner.tx + outer.c * inner.ty + outer.tx,
    ty: outer.b * inner.tx + outer.d * inner.ty + outer.ty,
  };
}

export function escapeXml(s) {
  return String(s).replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]);
}

/** Lerp helpers used by morph shapes. */
export const lerp = (a, b, t) => a + (b - a) * t;
export const lerpColor = (a, b, t) => a.map((v, i) => Math.round(lerp(v, b[i], t)));
export function lerpMatrix(a, b, t) {
  return { a: lerp(a.a, b.a, t), b: lerp(a.b, b.b, t), c: lerp(a.c, b.c, t), d: lerp(a.d, b.d, t), tx: lerp(a.tx, b.tx, t), ty: lerp(a.ty, b.ty, t) };
}

/** Wrap inner SVG markup (twip coordinates) as a standalone document sized in pixels. */
export function svgDocument(bounds, inner, defs = "", background = null) {
  const w = bounds.xmax - bounds.xmin, h = bounds.ymax - bounds.ymin;
  const bg = background ? `<rect x="${bounds.xmin}" y="${bounds.ymin}" width="${w}" height="${h}" ${paint("fill", background)}/>` : "";
  return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" ` +
    `viewBox="${bounds.xmin} ${bounds.ymin} ${w || 20} ${h || 20}" width="${num((w || 20) / 20)}" height="${num((h || 20) / 20)}">` +
    (defs ? `<defs>${defs}</defs>` : "") + bg + inner + `</svg>\n`;
}
