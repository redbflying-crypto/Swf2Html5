// Asset export: writes SVG/PNG/JPEG/JSON files for every character of a SWF plus frame snapshots.
import { mkdirSync, writeFileSync, readdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import { bitmapToFile } from "./images.mjs";
import { SvgRenderer } from "./svg/render.mjs";
import { glyphD } from "./svg/text.mjs";
import { morphBounds } from "./svg/morph.mjs";
import { num } from "./svg/util.mjs";

/** Font character to a portable JSON description (glyph outlines as SVG path data, font units, y down). */
export function fontToJson(font) {
  return {
    id: font.id, name: font.name, fullName: font.fullName ?? null, bold: !!font.bold, italic: !!font.italic,
    emSize: font.emSize, ascent: font.ascent ?? null, descent: font.descent ?? null, leading: font.leading ?? null,
    glyphs: font.glyphs.map((g, i) => ({ code: font.codes[i] ?? null, char: font.codes[i] !== undefined ? String.fromCodePoint(font.codes[i]) : null, advance: font.advances?.[i] ?? null, d: glyphD(font, i) })),
    kerning: font.kerning ?? [],
  };
}

/** Grid preview of all glyphs in a font. */
export function fontSheetSvg(font) {
  const cell = font.emSize * 1.3, cols = 16, rows = Math.max(1, Math.ceil(font.glyphs.length / cols));
  let body = "";
  font.glyphs.forEach((g, i) => {
    const x = (i % cols) * cell, y = Math.floor(i / cols) * cell;
    body += `<rect x="${x}" y="${y}" width="${cell}" height="${cell}" fill="none" stroke="#ddd" stroke-width="${font.emSize / 100}"/>`;
    body += `<path transform="translate(${num(x + cell * 0.1)} ${num(y + font.emSize)})" d="${glyphD(font, i)}" fill-rule="evenodd"/>`;
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${cols * cell} ${rows * cell}" width="${cols * 48}" height="${rows * 48}">${body}</svg>\n`;
}

/**
 * Export all assets of a parsed SWF into `outDir` (must not exist or be empty unless force).
 * Layout: images/ shapes/ morphs/ texts/ edittexts/ buttons/ sprites/ fonts/ sounds/ frames/ manifest.json
 * Options: force (write into a non-empty dir), frames, sprites (default true), fontPreviews (glyph sheet SVGs, default false)
 * @returns manifest object
 */
export function exportSwf(swf, outDir, { force = false, frames = true, sprites = true, fontPreviews = false } = {}) {
  if (existsSync(outDir) && readdirSync(outDir).length && !force) throw new Error(`Output directory is not empty: ${outDir} (use --force to write into it)`);
  const dir = (sub) => { const p = join(outDir, sub); mkdirSync(p, { recursive: true }); return p; };
  mkdirSync(outDir, { recursive: true });
  const manifest = {
    source: swf.path, version: swf.version, width: swf.frameSize.xmax / 20, height: swf.frameSize.ymax / 20,
    frameRate: swf.frameRate, frameCount: swf.frameCount, background: swf.bgColor,
    images: [], shapes: [], morphs: [], texts: [], edittexts: [], buttons: [], sprites: [], fonts: [], sounds: [], frames: [], warnings: [],
  };

  // Bitmaps first: shape fills reference them.
  const bitmaps = new Map();
  for (const c of swf.dict.values()) {
    if (c.type !== "bitmap") continue;
    try {
      const f = bitmapToFile(c);
      const name = `${c.id}.${f.ext}`;
      writeFileSync(join(dir("images"), name), f.data);
      const entry = { id: c.id, file: `images/${name}`, width: f.width, height: f.height };
      if (f.alphaPng) { writeFileSync(join(dir("images"), `${c.id}_alpha.png`), f.alphaPng); entry.alpha = `images/${c.id}_alpha.png`; }
      bitmaps.set(c.id, entry);
      manifest.images.push(entry);
    } catch (e) { manifest.warnings.push(`bitmap ${c.id}: ${e.message}`); }
  }
  const resolver = (prefix) => (id) => {
    const b = bitmaps.get(id);
    return b ? { href: prefix + b.file, width: b.width, height: b.height, maskHref: b.alpha ? prefix + b.alpha : undefined } : null;
  };
  const r = new SvgRenderer(swf, { bitmap: resolver("../") });
  const exportName = new Map(Object.entries(swf.exports).map(([k, v]) => [v, k]));
  const write = (sub, name, svg, list, extra = {}) => {
    writeFileSync(join(dir(sub), name), svg);
    list.push({ ...extra, file: `${sub}/${name}` });
  };

  for (const c of swf.dict.values()) {
    const meta = { id: c.id, ...(exportName.has(c.id) ? { linkage: exportName.get(c.id) } : {}) };
    try {
      switch (c.type) {
        case "shape": write("shapes", `${c.id}.svg`, r.characterDocument(c.id), manifest.shapes, { ...meta, bounds: c.bounds }); break;
        case "morph":
          write("morphs", `${c.id}_start.svg`, r.morphDocument(c.id, 0), manifest.morphs, { ...meta, bounds: morphBounds(c), ratio: 0 });
          write("morphs", `${c.id}_end.svg`, r.morphDocument(c.id, 65535), manifest.morphs, { ...meta, bounds: morphBounds(c), ratio: 65535 });
          break;
        case "text": write("texts", `${c.id}.svg`, r.characterDocument(c.id), manifest.texts, meta); break;
        case "edittext": write("edittexts", `${c.id}.svg`, r.characterDocument(c.id), manifest.edittexts, { ...meta, variable: c.variable, html: c.html, text: c.text ?? "" }); break;
        case "button": write("buttons", `${c.id}.svg`, r.characterDocument(c.id), manifest.buttons, meta); break;
        case "sprite": if (sprites) write("sprites", `${c.id}.svg`, r.characterDocument(c.id), manifest.sprites, { ...meta, frameCount: c.frameCount }); break;
        case "font": {
          writeFileSync(join(dir("fonts"), `${c.id}.json`), JSON.stringify(fontToJson(c)));
          const entry = { ...meta, name: c.name, bold: !!c.bold, italic: !!c.italic, glyphs: c.glyphs.length, file: `fonts/${c.id}.json` };
          if (fontPreviews) { writeFileSync(join(dir("fonts"), `${c.id}.svg`), fontSheetSvg(c)); entry.preview = `fonts/${c.id}.svg`; }
          manifest.fonts.push(entry);
          break;
        }
        case "sound": {
          // MP3 (format 2): strip the 2-byte SeekSamples header to get a plain MP3 stream.
          if (c.format === 2) { writeFileSync(join(dir("sounds"), `${c.id}.mp3`), c.data.subarray(2)); manifest.sounds.push({ ...meta, file: `sounds/${c.id}.mp3`, rate: c.rate, stereo: c.stereo }); }
          else manifest.warnings.push(`sound ${c.id}: format ${c.format} not exported (only MP3)`);
          break;
        }
      }
    } catch (e) { manifest.warnings.push(`${c.type} ${c.id}: ${e.message}`); }
  }
  // Streaming sound of the root timeline (and sprites) as MP3.
  const streams = [["root", swf.soundStream], ...[...swf.dict.values()].filter((c) => c.type === "sprite" && c.stream).map((c) => [`sprite${c.id}`, c.stream])];
  for (const [name, st] of streams) {
    if (!st?.blocks.length) continue;
    if (st.head.compression !== 2) { manifest.warnings.push(`stream ${name}: compression ${st.head.compression} not exported`); continue; }
    const data = Buffer.concat(st.blocks.map((b) => b.data.subarray(4))); // drop SampleCount + SeekSamples
    writeFileSync(join(dir("sounds"), `stream_${name}.mp3`), data);
    manifest.sounds.push({ stream: name, file: `sounds/stream_${name}.mp3`, startFrame: st.blocks[0].frame, rate: st.head.rate });
  }
  if (frames) {
    for (let n = 0; n < swf.timeline.length; n++) {
      write("frames", `frame_${String(n + 1).padStart(3, "0")}.svg`, r.frameDocument(n), manifest.frames, { frame: n + 1, labels: swf.timeline[n].labels });
    }
  }
  manifest.warnings.push(...r.warnings);
  manifest.warnings = [...new Set(manifest.warnings)];
  writeFileSync(join(outDir, "manifest.json"), JSON.stringify(manifest, null, 2));
  return manifest;
}
