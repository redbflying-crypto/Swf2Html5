// Human-readable dump of a parsed SWF: dictionary, timelines, buttons and disassembled ActionScript.
import { disasm } from "./avm1.mjs";

const exportNames = (swf, id) => Object.entries(swf.exports).filter(([, v]) => v === id).map(([k]) => k);

function fmtOp(o) {
  if (o.op === "remove") return `-d${o.depth}`;
  let s = `${o.move ? "~" : "+"}d${o.depth}`;
  if (o.id !== undefined) s += `#${o.id}`;
  if (o.name) s += `'${o.name}'`;
  if (o.clipDepth) s += ` clip${o.clipDepth}`;
  if (o.clipActions) s += ` [clipActions:${o.clipActions.map((c) => c.events.join("|")).join(",")}]`;
  if (o.filters) s += " filters";
  return s;
}

/** Summary of one SWF (no per-frame detail). */
export function summarize(swf) {
  const byType = {};
  for (const c of swf.dict.values()) byType[c.type] = (byType[c.type] || 0) + 1;
  return {
    file: swf.path,
    version: swf.version,
    width: swf.frameSize.xmax / 20,
    height: swf.frameSize.ymax / 20,
    frameRate: swf.frameRate,
    frameCount: swf.frameCount,
    actionScript: swf.fileAttributes?.as3 ? "AS3" : "AS1/2",
    background: swf.bgColor,
    characters: byType,
    exports: Object.keys(swf.exports).length,
    imports: swf.imports.length,
    initActions: swf.initActions.length,
    unknownTags: swf.unknownTags,
  };
}

/** Full text dump. */
export function dumpSwf(swf) {
  const L = [];
  const s = summarize(swf);
  L.push(`SWF v${s.version} ${s.width}x${s.height} @${s.frameRate}fps frames=${s.frameCount} bg=${s.background} ${s.actionScript}`);
  L.push(`characters: ${JSON.stringify(s.characters)} unknownTags: ${JSON.stringify(s.unknownTags)}`);
  L.push("imports: " + JSON.stringify(swf.imports));
  L.push("exports: " + JSON.stringify(swf.exports));
  for (const c of swf.dict.values()) {
    if (c.type === "font") L.push(`font ${c.id} "${c.name}" full="${c.fullName ?? ""}" bold=${!!c.bold} italic=${!!c.italic} glyphs=${c.glyphs.length}`);
    if (c.type === "edittext") L.push(`edittext ${c.id} var="${c.variable}" font=${c.font} size=${c.height / 20} html=${c.html} text=${JSON.stringify((c.text ?? "").slice(0, 300))}`);
    if (c.type === "bitmap") L.push(`bitmap ${c.id} ${c.format}${c.width ? ` ${c.width}x${c.height}` : ""}`);
    if (c.type === "sound") L.push(`sound ${c.id} format=${c.format} rate=${c.rate} stereo=${c.stereo} samples=${c.samples}`);
  }
  const timeline = (name, frames) => {
    L.push(`\n=== timeline ${name} (${frames.length} frames)`);
    frames.forEach((f, i) => {
      const extra = f.sounds.length ? " sounds:" + JSON.stringify(f.sounds) : "";
      L.push(`f${i + 1}${f.labels.length ? " <" + f.labels.join(",") + ">" : ""}: ${f.ops.map(fmtOp).join(" ")}${extra}`);
      f.actions.forEach((a) => L.push(disasm(a, "      ")));
      for (const o of f.ops) for (const c of o.clipActions ?? []) {
        L.push(`      onClipEvent(${c.events}) d${o.depth}:`);
        L.push(disasm(c.actions, "        "));
      }
    });
  };
  timeline("root", swf.timeline);
  for (const c of swf.dict.values()) {
    if (c.type === "sprite") {
      const exp = exportNames(swf, c.id);
      timeline(`sprite ${c.id}${exp.length ? " export=" + exp.join(",") : ""}`, c.frames);
    } else if (c.type === "button") {
      const recs = c.records.map((r) => `#${r.id}${r.up ? "U" : ""}${r.over ? "O" : ""}${r.down ? "D" : ""}${r.hit ? "H" : ""}`).join(" ");
      L.push(`\n=== button ${c.id} records=${recs}`);
      for (const cd of c.conds) {
        L.push(`   on(${cd.conds.join("|")}${cd.key ? " key" + cd.key : ""})`);
        L.push(disasm(cd.actions, "      "));
      }
    }
  }
  L.push("\n=== init actions (#initclip)");
  for (const ia of swf.initActions) {
    L.push(`-- sprite ${ia.spriteId} ${exportNames(swf, ia.spriteId).join(",")}`);
    L.push(disasm(ia.actions, "   "));
  }
  return L.join("\n");
}
