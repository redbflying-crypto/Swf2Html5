// Build step tests: SWF -> movie package consumed by the runtime.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseSwf } from "../src/index.mjs";
import { buildMovie, buildProject, findCaseMismatches } from "../src/build.mjs";
import { parseActionsBase64, actionsToBase64, parseActions } from "../src/avm1.mjs";
import { compactPath } from "../src/svg/shape.mjs";
import { buildSwf } from "./helpers.mjs";

test("buildMovie emits SVG shapes, timeline ops and action blocks", () => {
  const dir = mkdtempSync(join(tmpdir(), "swf2html5-build-"));
  try {
    const movie = buildMovie(parseSwf(buildSwf()), { filesDir: join(dir, "files"), filesUrl: "m_files/", sharedDir: join(dir, "shared"), sharedUrl: "shared/" });
    assert.equal(movie.format, "swf2html5-movie");
    assert.equal(movie.frameCount, 2);
    // Compact relative path data: same outline as "M0 0L100 0L100 100Q50 100 0 0Z".
    assert.match(movie.chars[1].svg, /<path d="m0 0l100 0l0 100q-50 0-100-100z" fill="#ff0000"/);
    assert.equal(movie.timeline[0].ops[0].name, "box");
    const raw = movie.blocks[movie.timeline[0].actions[0]];
    assert.equal(typeof raw, "string"); // base64 bytecode
    const block = parseActionsBase64(raw);
    assert.deepEqual(block.code.map((a) => a.op), ["Push", "Trace", "Stop", "End"]);
    assert.deepEqual(block.code[0].values, [{ t: "str", v: "hello" }]);
    assert.deepEqual(movie.timeline[1].labels, ["end"]);
    assert.equal(JSON.parse(JSON.stringify(movie)).chars[1].type, "shape"); // fully JSON-serialisable
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("compactPath keeps the same absolute coordinates", () => {
  const abs = "M100 200L150 200L150.5 260.25Q120 300 100 200ZM-10 -20L-30 -20Z";
  const rel = compactPath(abs);
  assert.match(rel, /^m100 200l50 0/);
  // Resolve the relative path back to absolute points and compare.
  const resolve = (d) => {
    const t = d.match(/[a-zA-Z]|-?\d+(?:\.\d+)?/g); const pts = []; let x = 0, y = 0, sx = 0, sy = 0, i = 0;
    while (i < t.length) {
      const c = t[i++];
      if (c === "z" || c === "Z") { x = sx; y = sy; pts.push("Z"); continue; }
      const n = c.toLowerCase() === "q" ? 4 : 2; const v = t.slice(i, i + n).map(Number); i += n;
      const rel = c === c.toLowerCase();
      const abs2 = v.map((k, j) => (rel ? k + (j % 2 ? y : x) : k));
      pts.push(c.toUpperCase(), ...abs2.map((k) => Math.round(k * 100) / 100));
      x = abs2[n - 2]; y = abs2[n - 1];
      if (c.toUpperCase() === "M") { sx = x; sy = y; }
    }
    return pts.join(" ");
  };
  assert.equal(resolve(rel), resolve(abs));
});

test("action blocks round-trip through base64 bytecode", () => {
  // Push double 1.5 (type 6, high word first), Push float, Push int, DefineFunction f(){ return 42 }, Stop, End
  const dbl = Buffer.alloc(8); dbl.writeDoubleLE(1.5);
  const dswf = Buffer.concat([dbl.subarray(4, 8), dbl.subarray(0, 4)]);
  const flt = Buffer.alloc(4); flt.writeFloatLE(0.25);
  const int = Buffer.alloc(4); int.writeInt32LE(-7);
  const body = Buffer.from([0x96, 5, 0, 7, 42, 0, 0, 0, 0x3e]); // Push int 42, Return
  const fnHead = Buffer.concat([Buffer.from("f\0"), Buffer.from([0, 0, body.length, 0])]);
  const bytes = Buffer.concat([
    Buffer.from([0x96, 9, 0, 6]), dswf,
    Buffer.from([0x96, 5, 0, 1]), flt,
    Buffer.from([0x96, 5, 0, 7]), int,
    Buffer.from([0x9b, fnHead.length, 0]), fnHead, body,
    Buffer.from([0x07, 0x00]),
  ]);
  const block = parseActions(bytes, 0, bytes.length);
  const back = parseActionsBase64(actionsToBase64(block));
  assert.deepEqual(back, block);
  assert.deepEqual(back.code.slice(0, 3).map((a) => a.values[0].v), [1.5, 0.25, -7]);
  assert.equal(back.code[3].op, "DefineFunction");
  assert.deepEqual(back.code[3].body.code.map((a) => a.op), ["Push", "Return"]);
});

test("findCaseMismatches reports references that only match when case is ignored", () => {
  const files = ["main.movie.json", "sims/FLARM.movie.json", "sims/glide.movie.json", "sub/page.movie.json", "sub/Data.xml"];
  const found = findCaseMismatches(files, new Map([
    ["main.movie.json", ["sims/flarm.swf", "sims/glide.swf", "missing/x.swf", "http://example.org/a.swf"]],
    ["sub/page.movie.json", ["data.xml"]], // relative to the movie's folder
  ]));
  assert.deepEqual(found.map((f) => [f.ref, f.actual]), [["sims/flarm.swf", "sims/FLARM.movie.json"], ["data.xml", "sub/Data.xml"]]);
});

test("buildProject writes movie packages, assets, runtime and index.html", () => {
  const dir = mkdtempSync(join(tmpdir(), "swf2html5-proj-"));
  try {
    const src = join(dir, "src"), out = join(dir, "out");
    mkdirSync(join(src, "sub"), { recursive: true });
    writeFileSync(join(src, "sub", "page.swf"), buildSwf({ compressed: true }));
    writeFileSync(join(src, "sub", "menu.xml"), "<menu/>");
    const r = buildProject(src, out, { main: "sub/page.swf" });
    assert.equal(r.movies.length, 1);
    assert.equal(r.copied, 1);
    assert.ok(existsSync(join(out, "sub", "page.movie.json")));
    assert.ok(existsSync(join(out, "sub", "menu.xml")));
    assert.ok(existsSync(join(out, "swf2html5", "runtime", "player.mjs")));
    assert.ok(existsSync(join(out, "swf2html5", "src", "svg", "shape.mjs")));
    assert.match(readFileSync(join(out, "index.html"), "utf8"), /"sub\/page"/);
    const index = JSON.parse(readFileSync(join(out, "swf2html5", "files.json"), "utf8"));
    assert.ok(index.includes("sub/page.movie.json") && index.includes("sub/menu.xml"));
    assert.ok(existsSync(join(out, "swf2html5", "src", "avm1.mjs"))); // bytecode decoder ships with the runtime
    // Starters and the file:// notice, for people who open index.html from disk.
    assert.ok(existsSync(join(out, "start.cmd")) && existsSync(join(out, "start.sh")));
    assert.ok(existsSync(join(out, "swf2html5", "runtime", "serve.ps1")));
    assert.match(readFileSync(join(out, "start.cmd"), "utf8"), /swf2html5\\runtime\\serve\.ps1/);
    const html = readFileSync(join(out, "index.html"), "utf8");
    assert.match(html, /location\.protocol === "file:"/);
    assert.ok(html.indexOf('location.protocol === "file:"') < html.indexOf('type="module"'), "notice runs before the module script");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
