// Build step: converts SWF files into movie packages (JSON + assets) for the HTML5 runtime.
//
// <out>/<rel>.movie.json      timelines, characters (shapes/text as SVG), ActionScript blocks
// <out>/<rel>_files/          bitmaps and sounds of that movie
// <out>/shared/fonts/<h>.json fonts, deduplicated by content across all movies
// <out>/shared/init/<h>.json  #initclip code (e.g. component frameworks), deduplicated
// <out>/swf2html5/...         runtime modules
// <out>/index.html            player page (?movie=<rel> selects the movie)
import { mkdirSync, writeFileSync, readdirSync, statSync, copyFileSync, existsSync, readFileSync } from "node:fs";
import { join, relative, dirname, posix, sep, extname } from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { loadSwf } from "./parse.mjs";
import { bitmapToFile } from "./images.mjs";
import { shapeToSvg, DefsContext } from "./svg/shape.mjs";
import { staticTextToSvg, GlyphRegistry } from "./svg/text.mjs";
import { fontToJson } from "./export.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const sha = (s) => createHash("sha1").update(s).digest("hex").slice(0, 16);
const toPosix = (p) => p.split(sep).join("/");

/** Convert one parsed SWF into a movie package object; writes assets into filesDir. */
export function buildMovie(swf, { filesDir, filesUrl, sharedDir, sharedUrl }) {
  const blocks = [];
  const blockIndex = new Map();
  const addBlock = (b) => {
    const key = JSON.stringify(b);
    if (!blockIndex.has(key)) { blockIndex.set(key, blocks.length); blocks.push(b); }
    return blockIndex.get(key);
  };
  const ensureDir = (d) => { mkdirSync(d, { recursive: true }); return d; };
  const warnings = [];

  // Bitmaps.
  const bitmaps = new Map();
  for (const c of swf.dict.values()) {
    if (c.type !== "bitmap") continue;
    try {
      const f = bitmapToFile(c);
      const name = `${c.id}.${f.ext}`;
      writeFileSync(join(ensureDir(filesDir), name), f.data);
      const b = { href: `$BASE$${filesUrl}${name}`, width: f.width, height: f.height };
      if (f.alphaPng) { writeFileSync(join(filesDir, `${c.id}_alpha.png`), f.alphaPng); b.maskHref = `$BASE$${filesUrl}${c.id}_alpha.png`; }
      bitmaps.set(c.id, b);
    } catch (e) { warnings.push(`bitmap ${c.id}: ${e.message}`); }
  }
  const resolveBitmap = (id) => bitmaps.get(id) ?? null;

  // Fonts (shared).
  const fonts = {};
  for (const c of swf.dict.values()) {
    if (c.type !== "font" || !c.glyphs.length) continue;
    const json = JSON.stringify(fontToJson(c));
    const h = sha(json);
    const file = join(ensureDir(join(sharedDir, "fonts")), `${h}.json`);
    if (!existsSync(file)) writeFileSync(file, json);
    fonts[c.id] = { name: c.name, fullName: c.fullName ?? null, bold: !!c.bold, italic: !!c.italic, file: `${sharedUrl}fonts/${h}.json` };
  }

  const convFrames = (frames) => frames.map((f) => {
    const out = { ops: f.ops.map((o) => {
      if (!o.clipActions) return o;
      return { ...o, clipActions: o.clipActions.map((c) => ({ events: c.events, keyCode: c.keyCode, block: addBlock(c.actions) })) };
    }) };
    if (f.actions.length) out.actions = f.actions.map(addBlock);
    if (f.labels.length) out.labels = f.labels;
    if (f.sounds.length) out.sounds = f.sounds;
    return out;
  });
  const streamFile = (st, name) => {
    if (!st?.blocks.length) return null;
    if (st.head.compression !== 2) { warnings.push(`stream ${name}: compression ${st.head.compression} unsupported`); return null; }
    const fname = `stream_${name}.mp3`;
    writeFileSync(join(ensureDir(filesDir), fname), Buffer.concat(st.blocks.map((b) => b.data.subarray(4))));
    return { href: `$BASE$${filesUrl}${fname}`, startFrame: st.blocks[0].frame, rate: st.head.rate };
  };

  // Characters.
  const chars = {};
  const textGlyphs = {};
  const glyphs = new GlyphRegistry("g", (id) => {
    const m = /^g(\d+)_(\d+)$/.exec(id);
    (textGlyphs[m[1]] ??= []).push(Number(m[2]));
  });
  for (const c of swf.dict.values()) {
    try {
      switch (c.type) {
        case "shape": {
          const ctx = new DefsContext(`s${c.id}`, resolveBitmap);
          const body = shapeToSvg(c, ctx);
          chars[c.id] = { type: "shape", bounds: c.bounds, svg: ctx.defs.join("") + body };
          break;
        }
        case "morph": chars[c.id] = { type: "morph", bounds: c.bounds, bounds2: c.bounds2, fills: c.fills, lines: c.lines, records: c.records, records2: c.records2 }; break;
        case "text": chars[c.id] = { type: "text", bounds: c.bounds, matrix: c.matrix, svg: staticTextToSvg(c, swf.dict, glyphs) }; break;
        case "edittext": { const { type, ...rest } = c; chars[c.id] = { type: "edittext", ...rest }; break; }
        case "sprite": {
          const s = { type: "sprite", frameCount: c.frameCount, frames: convFrames(c.frames) };
          const st = streamFile(c.stream, `sprite${c.id}`);
          if (st) s.stream = st;
          chars[c.id] = s;
          break;
        }
        case "button": chars[c.id] = { type: "button", trackAsMenu: !!c.trackAsMenu, records: c.records, sounds: c.sounds, conds: c.conds.map((cd) => ({ conds: cd.conds, key: cd.key, block: addBlock(cd.actions) })) }; break;
        case "bitmap": if (bitmaps.has(c.id)) chars[c.id] = { type: "bitmap", ...bitmaps.get(c.id) }; break;
        case "sound": {
          if (c.format !== 2) { warnings.push(`sound ${c.id}: format ${c.format} unsupported`); break; }
          const fname = `${c.id}.mp3`;
          writeFileSync(join(ensureDir(filesDir), fname), c.data.subarray(2));
          chars[c.id] = { type: "sound", href: `$BASE$${filesUrl}${fname}`, rate: c.rate, stereo: c.stereo, samples: c.samples };
          break;
        }
        case "video": chars[c.id] = { type: "video", width: c.width, height: c.height }; warnings.push(`video ${c.id}: frames not converted`); break;
        case "font": break;
        default: warnings.push(`character ${c.id}: type ${c.type} unsupported`);
      }
    } catch (e) { warnings.push(`${c.type} ${c.id}: ${e.message}`); }
  }

  // #initclip blocks are usually identical framework code in every movie: share them.
  let initActions = null;
  if (swf.initActions.length) {
    const json = JSON.stringify(swf.initActions.map((ia) => ({ spriteId: ia.spriteId, actions: ia.actions })));
    const h = sha(json);
    const file = join(ensureDir(join(sharedDir, "init")), `${h}.json`);
    if (!existsSync(file)) writeFileSync(file, json);
    initActions = `${sharedUrl}init/${h}.json`;
  }

  const movie = {
    format: "swf2html5-movie", formatVersion: 1,
    swfVersion: swf.version, width: swf.frameSize.xmax / 20, height: swf.frameSize.ymax / 20,
    frameRate: swf.frameRate, frameCount: swf.frameCount, background: swf.bgColor,
    exports: swf.exports, imports: swf.imports, fonts, textGlyphs, chars,
    timeline: convFrames(swf.timeline), blocks, initActions, warnings,
  };
  const st = streamFile(swf.soundStream, "root");
  if (st) movie.stream = st;
  return movie;
}

/** Copy the runtime modules next to the output. */
export function writeRuntime(outDir) {
  const files = [
    ["runtime/player.mjs"], ["runtime/avm1.mjs"], ["runtime/globals.mjs"], ["runtime/display.mjs"], ["runtime/player.css"],
    ["src/svg/util.mjs"], ["src/svg/shape.mjs"], ["src/svg/morph.mjs"], ["src/svg/text.mjs"],
  ];
  for (const [f] of files) {
    const dst = join(outDir, "swf2html5", f);
    mkdirSync(dirname(dst), { recursive: true });
    copyFileSync(join(ROOT, f), dst);
  }
}

export function indexHtml(defaultMovie) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>swf2html5 player</title>
<link rel="stylesheet" href="swf2html5/runtime/player.css">
</head>
<body>
<div id="stage" class="swf2html5-stage"></div>
<script type="module">
import { Player } from "./swf2html5/runtime/player.mjs";
const params = new URLSearchParams(location.search);
const movie = params.get("movie") || ${JSON.stringify(defaultMovie)};
const player = new Player(document.getElementById("stage"), { debug: params.has("debug") });
window.player = player;
// FlashVars: every query parameter except movie/debug becomes a root variable (e.g. ?lang=en).
const flashVars = [...params].filter(([k]) => k !== "movie" && k !== "debug");
player.load(movie.endsWith(".movie.json") ? movie : movie + ".movie.json", { flashVars: Object.fromEntries(flashVars) }).catch((e) => { console.error(e); document.getElementById("stage").textContent = "Failed to load " + movie + ": " + e.message; });
</script>
</body>
</html>
`;
}

const WEB_ASSETS = new Set([".png", ".jpg", ".jpeg", ".gif", ".mp3", ".xml", ".txt", ".css", ".json", ".flv", ".mp4"]);

/**
 * Build every SWF under `src` (a folder or one .swf) into `outDir`.
 * @returns {{ movies: Array, warnings: Array, copied: number }}
 */
export function buildProject(src, outDir, { main = null, log = () => {} } = {}) {
  const isFile = statSync(src).isFile();
  const srcRoot = isFile ? dirname(src) : src;
  const swfs = [], assets = [];
  if (isFile) swfs.push(src);
  else (function walk(d) {
    for (const f of readdirSync(d)) {
      const p = join(d, f);
      if (statSync(p).isDirectory()) { if (!/\.app$/i.test(f)) walk(p); continue; }
      const ext = extname(f).toLowerCase();
      if (ext === ".swf") swfs.push(p); else if (WEB_ASSETS.has(ext)) assets.push(p);
    }
  })(src);
  mkdirSync(outDir, { recursive: true });
  const sharedDir = join(outDir, "shared");
  const movies = [];
  for (const file of swfs.sort()) {
    const rel = toPosix(relative(srcRoot, file)).replace(/\.swf$/i, "");
    const depth = rel.split("/").length - 1;
    const sharedUrl = "../".repeat(depth) + "shared/";
    const base = posix.basename(rel);
    const t = Date.now();
    try {
      const movie = buildMovie(loadSwf(file), { filesDir: join(outDir, `${rel}_files`), filesUrl: `${base}_files/`, sharedDir, sharedUrl });
      const outFile = join(outDir, `${rel}.movie.json`);
      mkdirSync(dirname(outFile), { recursive: true });
      writeFileSync(outFile, JSON.stringify(movie));
      movies.push({ rel, ms: Date.now() - t, warnings: movie.warnings });
      log(`${rel} (${Date.now() - t} ms)`);
    } catch (e) {
      movies.push({ rel, error: e.message });
      log(`ERROR ${rel}: ${e.message}`);
    }
  }
  for (const a of assets) {
    const dst = join(outDir, relative(srcRoot, a));
    mkdirSync(dirname(dst), { recursive: true });
    copyFileSync(a, dst);
  }
  writeRuntime(outDir);
  const defaultMovie = main ? toPosix(main).replace(/\.swf$/i, "") : movies.find((m) => !m.error)?.rel;
  writeFileSync(join(outDir, "index.html"), indexHtml(defaultMovie ?? ""));
  return { movies, copied: assets.length };
}
