// SVG export tests.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseSwf } from "../src/index.mjs";
import { buildLayers, fillPathData, shapeToSvg, DefsContext } from "../src/svg/shape.mjs";
import { morphAt } from "../src/svg/morph.mjs";
import { parseFlashHtml } from "../src/svg/text.mjs";
import { SvgRenderer, displayListAt } from "../src/svg/render.mjs";
import { encodePng, imageSize } from "../src/images.mjs";
import { exportSwf } from "../src/export.mjs";
import { buildSwf } from "./helpers.mjs";

test("fill edges chain into one closed contour", () => {
  const swf = parseSwf(buildSwf());
  const shape = swf.dict.get(1);
  const [layer] = buildLayers(shape.records, shape.fills, shape.lines);
  const d = fillPathData(layer.fillEdges.get(1));
  // Curve from (100,100): control = (100-50, 100+0), anchor = control + (-50,-100) = (0,0).
  assert.equal(d, "M0 0L100 0L100 100Q50 100 0 0Z");
  const svg = shapeToSvg(shape, new DefsContext("t"));
  assert.match(svg, /fill="#ff0000"/);
});

test("fill0 edges are reversed so both sides of a shared edge close", () => {
  // Square 100x100 split at x=50: left half fill 1, right half fill 2 (y down; fill1 = right of edge direction).
  // The outline runs counter-clockwise on screen, so the interior is on the left (fill0).
  const recs = [
    { type: "style", moveTo: [0, 0], fill0: 1, fill1: 0 },
    { type: "line", dx: 0, dy: 100 },   // (0,0)->(0,100)
    { type: "line", dx: 50, dy: 0 },    // ->(50,100)
    { type: "style", fill0: 2 },
    { type: "line", dx: 50, dy: 0 },    // ->(100,100)
    { type: "line", dx: 0, dy: -100 },  // ->(100,0)
    { type: "line", dx: -50, dy: 0 },   // ->(50,0)
    { type: "style", fill0: 1 },
    { type: "line", dx: -50, dy: 0 },   // ->(0,0)
    { type: "style", moveTo: [50, 0], fill0: 2, fill1: 1 },
    { type: "line", dx: 0, dy: 100 },   // shared middle edge, going down: fill1 (west) = 1, fill0 (east) = 2
  ];
  const [layer] = buildLayers(recs, [{}, {}], []);
  assert.equal(fillPathData(layer.fillEdges.get(1)), "M0 100L0 0L50 0L50 100L0 100Z");
  assert.equal(fillPathData(layer.fillEdges.get(2)), "M100 100L50 100L50 0L100 0L100 100Z");
});

test("gradients map to userSpaceOnUse defs with the Flash 32768-twip gradient square", () => {
  const ctx = new DefsContext("g");
  const shape = {
    fills: [{ type: "linear", matrix: { a: 0.5, b: 0, c: 0, d: 0.5, tx: 100, ty: 0 }, gradient: { spread: 0, interp: 0, stops: [{ ratio: 0, color: [0, 0, 0, 255] }, { ratio: 255, color: [255, 255, 255, 128] }] } }],
    lines: [],
    records: [{ type: "style", moveTo: [0, 0], fill1: 1 }, { type: "line", dx: 100, dy: 0 }, { type: "line", dx: 0, dy: 100 }, { type: "line", dx: -100, dy: -100 }],
  };
  const svg = shapeToSvg(shape, ctx);
  assert.match(svg, /fill="url\(#g_0\)"/);
  assert.match(ctx.defs[0], /<linearGradient id="g_0" gradientUnits="userSpaceOnUse" gradientTransform="matrix\(0.5 0 0 0.5 100 0\)" x1="-16384" y1="0" x2="16384" y2="0">/);
  assert.match(ctx.defs[0], /stop-opacity="0.502"/);
});

test("morph shapes interpolate geometry and colors", () => {
  const m = {
    fills: [{ type: "solid", color: [0, 0, 0, 255], color2: [255, 255, 255, 255] }], lines: [],
    records: [{ type: "style", moveTo: [0, 0], fill1: 1 }, { type: "line", dx: 100, dy: 0 }, { type: "line", dx: -100, dy: 100 }],
    records2: [{ type: "style", moveTo: [0, 0] }, { type: "line", dx: 200, dy: 0 }, { type: "curve", cx: -100, cy: 100, ax: -100, ay: 100 }],
  };
  const half = morphAt(m, 65535 / 2);
  assert.deepEqual(half.fills[0].color, [128, 128, 128, 255]);
  assert.deepEqual(half.records[1], { type: "line", dx: 150, dy: 0 });
  assert.equal(half.records[2].type, "curve"); // line promoted to curve to pair with the end curve
});

test("Flash HTML text parses paragraphs, fonts and entities", () => {
  const base = { face: "Arial", size: 12, color: [0, 0, 0, 255], bold: false, italic: false, align: "left", letterSpacing: 0, leading: 0, indent: 0 };
  const paras = parseFlashHtml('<p align="center"><font face="Gotham" size="24" color="#ff0000">Hi &amp; <b>bye</b></font></p><p>Second<br>line</p>', base);
  assert.equal(paras.length, 3);
  assert.equal(paras[0].align, "center");
  assert.deepEqual(paras[0].runs.map((r) => r.text), ["Hi & ", "bye"]);
  assert.equal(paras[0].runs[0].fmt.face, "Gotham");
  assert.equal(paras[0].runs[0].fmt.size, 24);
  assert.deepEqual(paras[0].runs[0].fmt.color, [255, 0, 0, 255]);
  assert.equal(paras[0].runs[1].fmt.bold, true);
  assert.deepEqual(paras.slice(1).map((p) => p.runs.map((r) => r.text).join("")), ["Second", "line"]);
});

test("display list replay places, moves and removes objects", () => {
  const frames = [
    { ops: [{ op: "place", depth: 1, id: 5, matrix: { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 }, name: "a" }] },
    { ops: [{ op: "place", depth: 1, move: true, matrix: { a: 1, b: 0, c: 0, d: 1, tx: 40, ty: 0 } }] },
    { ops: [{ op: "remove", depth: 1 }] },
  ];
  assert.equal(displayListAt(frames, 1).get(1).matrix.tx, 40);
  assert.equal(displayListAt(frames, 1).get(1).name, "a");
  assert.equal(displayListAt(frames, 1).get(1).id, 5);
  assert.equal(displayListAt(frames, 2).size, 0);
});

test("frame snapshot renders the placed shape at stage size", () => {
  const swf = parseSwf(buildSwf());
  const svg = new SvgRenderer(swf).frameDocument(0);
  assert.match(svg, /^<svg [^>]*viewBox="0 0 1000 800" width="50" height="40">/);
  assert.match(svg, /<g id="c1"><path d="M0 0L100 0L100 100Q50 100 0 0Z" fill="#ff0000" fill-rule="evenodd"\/><\/g>/);
  assert.match(svg, /<use href="#c1"\/>/);
  assert.doesNotMatch(new SvgRenderer(swf).frameDocument(1), /<use/); // removed in frame 2
});

test("PNG encoder writes a valid header readable by imageSize", () => {
  const png = encodePng(3, 2, Buffer.alloc(3 * 2 * 4, 255));
  assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  assert.deepEqual(imageSize(png), { width: 3, height: 2 });
});

test("exportSwf writes shapes, frames and a manifest", () => {
  const dir = mkdtempSync(join(tmpdir(), "swf2html5-"));
  try {
    const out = join(dir, "out");
    const m = exportSwf(parseSwf(buildSwf()), out);
    assert.equal(m.shapes.length, 1);
    assert.equal(m.frames.length, 2);
    assert.ok(existsSync(join(out, "shapes", "1.svg")));
    assert.ok(existsSync(join(out, "frames", "frame_001.svg")));
    assert.equal(JSON.parse(readFileSync(join(out, "manifest.json"), "utf8")).frameCount, 2);
    assert.throws(() => exportSwf(parseSwf(buildSwf()), out), /not empty/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
