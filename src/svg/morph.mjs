// Morph shapes (shape tweens): interpolate start/end records and styles at a given ratio.
import { lerp, lerpColor, lerpMatrix } from "./util.mjs";

function lerpFill(f, t) {
  if (f.type === "solid") return { type: "solid", color: lerpColor(f.color, f.color2, t) };
  if (f.type === "bitmap") return { type: "bitmap", bitmapId: f.bitmapId, repeat: f.repeat, smooth: f.smooth, matrix: lerpMatrix(f.matrix, f.matrix2, t) };
  const stops = f.gradient.stops.map((s, i) => {
    const e = f.gradient2.stops[i];
    return { ratio: Math.round(lerp(s.ratio, e.ratio, t)), color: lerpColor(s.color, e.color, t) };
  });
  return { type: f.type, matrix: lerpMatrix(f.matrix, f.matrix2, t), gradient: { spread: f.gradient.spread, interp: f.gradient.interp, stops } };
}
function lerpLine(l, t) {
  const out = { ...l, width: Math.round(lerp(l.width, l.width2, t)), color: lerpColor(l.color, l.color2, t) };
  if (l.fill) out.fill = lerpFill(l.fill, t);
  return out;
}
const asCurve = (r) => (r.type === "curve" ? r : { type: "curve", cx: r.dx / 2, cy: r.dy / 2, ax: r.dx / 2, ay: r.dy / 2 });

/**
 * Build a plain shape { records, fills, lines } for a morph at `ratio` (0..65535, as in PlaceObject).
 * Edges are paired in order; a straight edge paired with a curve is promoted to a curve.
 */
export function morphAt(m, ratio = 0) {
  const t = Math.min(1, Math.max(0, ratio / 65535));
  const fills = m.fills.map((f) => lerpFill(f, t));
  const lines = m.lines.map((l) => lerpLine(l, t));
  const end = m.records2;
  const records = [];
  let j = 0;
  const nextEnd = (wantMove) => {
    while (j < end.length) {
      const r = end[j];
      if (r.type === "style") {
        j++;
        if (wantMove && r.moveTo) return r;
        continue;
      }
      if (wantMove) return null; // no matching moveTo before next edge
      j++;
      return r;
    }
    return null;
  };
  for (const r of m.records) {
    if (r.type === "style") {
      const out = { ...r };
      if (r.moveTo) {
        const save = j;
        const e = nextEnd(true);
        if (e) out.moveTo = [Math.round(lerp(r.moveTo[0], e.moveTo[0], t)), Math.round(lerp(r.moveTo[1], e.moveTo[1], t))];
        else j = save;
      }
      delete out.newStyles; // morph shapes have no style changes
      records.push(out);
      continue;
    }
    const e = nextEnd(false);
    if (!e) { records.push(r); continue; }
    if (r.type === "line" && e.type === "line") {
      records.push({ type: "line", dx: lerp(r.dx, e.dx, t), dy: lerp(r.dy, e.dy, t) });
    } else {
      const a = asCurve(r), b = asCurve(e);
      records.push({ type: "curve", cx: lerp(a.cx, b.cx, t), cy: lerp(a.cy, b.cy, t), ax: lerp(a.ax, b.ax, t), ay: lerp(a.ay, b.ay, t) });
    }
  }
  return { records, fills, lines, bounds: t < 0.5 ? m.bounds : m.bounds2 };
}

/** Union of start and end bounds. */
export function morphBounds(m) {
  return {
    xmin: Math.min(m.bounds.xmin, m.bounds2.xmin), xmax: Math.max(m.bounds.xmax, m.bounds2.xmax),
    ymin: Math.min(m.bounds.ymin, m.bounds2.ymin), ymax: Math.max(m.bounds.ymax, m.bounds2.ymax),
  };
}
