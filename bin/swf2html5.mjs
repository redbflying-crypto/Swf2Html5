#!/usr/bin/env node
// swf2html5 command-line interface.
import { readdirSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { loadSwf } from "../src/parse.mjs";
import { dumpSwf, summarize } from "../src/dump.mjs";
import { exportSwf } from "../src/export.mjs";
import { SvgRenderer } from "../src/svg/render.mjs";
import { buildProject } from "../src/build.mjs";

const USAGE = `swf2html5 - inspect and decompile Adobe Flash (SWF) files for HTML5 rebuilds

Usage:
  swf2html5 info <file.swf> [--json]          Header, character counts, ActionScript version
  swf2html5 dump <file.swf> [-o out.txt]      Full dump: dictionary, timelines, buttons, AVM1 disassembly
  swf2html5 census <dir> [--json]             Summarize every .swf under a directory
  swf2html5 export <file.swf> <outdir> [--force] [--no-frames] [--no-sprites] [--font-previews]
                                              Export shapes, morphs, text, fonts, buttons, sprites,
                                              bitmaps, sounds and frame snapshots (SVG/PNG/JPEG/MP3/JSON)
  swf2html5 frame <file.swf> <n> -o out.svg   Render root frame n (1-based) as an SVG snapshot
  swf2html5 build <file.swf|dir> <outdir> [--main main.swf] [--quiet]
                                              Convert SWFs into an HTML5 site (runtime + movie packages)
  swf2html5 help                              Show this help
`;

function findSwfs(dir) {
  const out = [];
  (function walk(d) {
    for (const f of readdirSync(d)) {
      const p = join(d, f);
      const st = statSync(p);
      if (st.isDirectory()) walk(p);
      else if (f.toLowerCase().endsWith(".swf")) out.push(p);
    }
  })(dir);
  return out.sort();
}

function main(argv) {
  const [cmd, target, ...rest] = argv;
  const json = rest.includes("--json");
  const oIdx = rest.indexOf("-o");
  const outFile = oIdx >= 0 ? rest[oIdx + 1] : null;
  switch (cmd) {
    case "info": {
      if (!target) return fail("info needs a .swf path");
      const s = summarize(loadSwf(resolve(target)));
      console.log(json ? JSON.stringify(s, null, 2) : Object.entries(s).map(([k, v]) => `${k}: ${typeof v === "object" ? JSON.stringify(v) : v}`).join("\n"));
      return 0;
    }
    case "dump": {
      if (!target) return fail("dump needs a .swf path");
      const text = dumpSwf(loadSwf(resolve(target)));
      if (outFile) writeFileSync(outFile, text); else console.log(text);
      return 0;
    }
    case "census": {
      if (!target) return fail("census needs a directory");
      const rows = [];
      let failed = 0;
      for (const f of findSwfs(resolve(target))) {
        try { rows.push(summarize(loadSwf(f))); }
        catch (e) { failed++; rows.push({ file: f, error: e.message }); }
      }
      if (json) { console.log(JSON.stringify(rows, null, 2)); return failed ? 1 : 0; }
      const totals = {};
      for (const r of rows) {
        if (r.error) { console.log(`ERROR ${r.file}: ${r.error}`); continue; }
        console.log(`${r.file}  v${r.version} ${r.width}x${r.height} ${r.frameRate}fps ${r.frameCount}fr ${r.actionScript}`);
        for (const [k, v] of Object.entries(r.characters)) totals[k] = (totals[k] || 0) + v;
      }
      console.log(`\n${rows.length} files, ${failed} failed. Characters: ${JSON.stringify(totals)}`);
      return failed ? 1 : 0;
    }
    case "export": {
      const out = rest.find((a) => !a.startsWith("-"));
      if (!target || !out) return fail("export needs a .swf path and an output directory");
      const m = exportSwf(loadSwf(resolve(target)), resolve(out), { force: rest.includes("--force"), frames: !rest.includes("--no-frames"), sprites: !rest.includes("--no-sprites"), fontPreviews: rest.includes("--font-previews") });
      const counts = ["images", "shapes", "morphs", "texts", "edittexts", "buttons", "sprites", "fonts", "sounds", "frames"].map((k) => `${k}=${m[k].length}`).join(" ");
      console.log(`exported to ${resolve(out)}\n${counts}`);
      if (m.warnings.length) console.log(`warnings (${m.warnings.length}):\n  ` + m.warnings.slice(0, 20).join("\n  "));
      return 0;
    }
    case "build": {
      const out = rest.find((a) => !a.startsWith("-"));
      if (!target || !out) return fail("build needs a .swf file or folder and an output directory");
      const mIdx = rest.indexOf("--main");
      const main = mIdx >= 0 ? rest[mIdx + 1] : null;
      const t = Date.now();
      const r = buildProject(resolve(target), resolve(out), { main, log: rest.includes("--quiet") ? () => {} : (s) => console.log(s) });
      const errors = r.movies.filter((m) => m.error);
      const warnings = r.movies.reduce((n, m) => n + (m.warnings?.length ?? 0), 0);
      console.log(`\nbuilt ${r.movies.length - errors.length}/${r.movies.length} movies, copied ${r.copied} assets, ${warnings} warnings, ${((Date.now() - t) / 1000).toFixed(1)} s`);
      console.log(`open ${resolve(out, "index.html")} through a web server (e.g. npx http-server ${out})`);
      return errors.length ? 1 : 0;
    }
    case "frame": {
      const n = Number(rest[0]);
      if (!target || !Number.isInteger(n) || n < 1 || !outFile) return fail("frame needs a .swf path, a 1-based frame number and -o out.svg");
      const swf = loadSwf(resolve(target));
      if (n > swf.timeline.length) return fail(`frame ${n} out of range (1..${swf.timeline.length})`);
      writeFileSync(outFile, new SvgRenderer(swf).frameDocument(n - 1));
      return 0;
    }
    case undefined: case "help": case "--help": case "-h":
      console.log(USAGE); return 0;
    default:
      return fail(`unknown command "${cmd}"`);
  }
}
function fail(msg) { console.error(`swf2html5: ${msg}\n\n${USAGE}`); return 2; }

process.exitCode = main(process.argv.slice(2));
