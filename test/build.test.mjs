// Build step tests: SWF -> movie package consumed by the runtime.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseSwf } from "../src/index.mjs";
import { buildMovie, buildProject } from "../src/build.mjs";
import { buildSwf } from "./helpers.mjs";

test("buildMovie emits SVG shapes, timeline ops and action blocks", () => {
  const dir = mkdtempSync(join(tmpdir(), "swf2html5-build-"));
  try {
    const movie = buildMovie(parseSwf(buildSwf()), { filesDir: join(dir, "files"), filesUrl: "m_files/", sharedDir: join(dir, "shared"), sharedUrl: "shared/" });
    assert.equal(movie.format, "swf2html5-movie");
    assert.equal(movie.frameCount, 2);
    assert.match(movie.chars[1].svg, /<path d="M0 0L100 0L100 100Q50 100 0 0Z" fill="#ff0000"/);
    assert.equal(movie.timeline[0].ops[0].name, "box");
    const block = movie.blocks[movie.timeline[0].actions[0]];
    assert.deepEqual(block.code.map((a) => a.op), ["Push", "Trace", "Stop", "End"]);
    assert.deepEqual(movie.timeline[1].labels, ["end"]);
    assert.equal(JSON.parse(JSON.stringify(movie)).chars[1].type, "shape"); // fully JSON-serialisable
  } finally { rmSync(dir, { recursive: true, force: true }); }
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
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
