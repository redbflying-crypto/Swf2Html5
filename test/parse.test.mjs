// Parser tests: build a tiny SWF in memory and parse it (no sample files needed).
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseSwf, disasm, summarize } from "../src/index.mjs";
import { buildSwf } from "./helpers.mjs";

function checkParsed(swf) {
  assert.equal(swf.version, 9);
  assert.equal(swf.frameSize.xmax / 20, 50);
  assert.equal(swf.frameRate, 24);
  assert.equal(swf.frameCount, 2);
  assert.deepEqual(swf.bgColor, [0x11, 0x22, 0x33, 255]);

  const shape = swf.dict.get(1);
  assert.equal(shape.type, "shape");
  assert.deepEqual(shape.fills[0], { type: "solid", color: [255, 0, 0, 255] });
  assert.deepEqual(shape.records.map((r) => r.type), ["style", "line", "line", "curve"]);
  assert.deepEqual(shape.records[1], { type: "line", dx: 100, dy: 0 });
  assert.deepEqual(shape.records[3], { type: "curve", cx: -50, cy: 0, ax: -50, ay: -100 });

  assert.equal(swf.timeline.length, 2);
  const [f1, f2] = swf.timeline;
  assert.equal(f1.ops[0].name, "box");
  assert.equal(f1.ops[0].id, 1);
  const ops = f1.actions[0].code.map((a) => a.op);
  assert.deepEqual(ops, ["Push", "Trace", "Stop", "End"]);
  assert.deepEqual(f1.actions[0].code[0].values, [{ t: "str", v: "hello" }]);
  assert.match(disasm(f1.actions[0]), /Push "hello"/);
  assert.deepEqual(f2.labels, ["end"]);
  assert.deepEqual(f2.ops, [{ op: "remove", depth: 1 }]);

  const s = summarize(swf);
  assert.equal(s.actionScript, "AS1/2");
  assert.deepEqual(s.characters, { shape: 1 });
}

test("parses an uncompressed (FWS) SWF", () => checkParsed(parseSwf(buildSwf())));
test("parses a zlib-compressed (CWS) SWF", () => checkParsed(parseSwf(buildSwf({ compressed: true }))));
test("rejects non-SWF input", () => assert.throws(() => parseSwf(Buffer.from("GIF89a....")), /Not a SWF/));
