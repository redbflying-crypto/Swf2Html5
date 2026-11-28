// AVM1 interpreter tests (no DOM needed): value semantics and bytecode execution.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Realm, AVM1, DO, numberToString } from "../runtime/avm1.mjs";
import { installGlobals, parseXmlLenient } from "../runtime/globals.mjs";

// ---------- harness ----------
function setup() {
  const traces = [];
  const player = {
    debug: false, keys: { down: new Set(), lastCode: 0, lastAscii: 0 }, stageWidth: 550, stageHeight: 400,
    trace: (s) => traces.push(s), afterScript() {}, safely: (f) => f(), requestRender() {}, movieKey: () => "/test",
    registerClass() {}, level: () => undefined, stopAllSounds() {},
  };
  const R = new Realm(player);
  const avm = new AVM1(R, player);
  player.avm = avm;
  installGlobals(R, player);
  // Minimal timeline stand-in: frame scripts only need an AS object and a root.
  const clip = { kind: "movieclip", parent: null, removed: false, targetPath: () => "_level0", root() { return clip; } };
  clip.as = R.newObject(R.OP);
  Object.defineProperty(clip.as, DO, { value: clip });
  clip.childByName = () => undefined;
  clip.getProp = () => undefined;
  clip.setProp = () => {};
  return { R, avm, clip, traces, run: (items) => avm.runBlock(asm(items), clip) };
}

/** Tiny assembler: arrays like ["Push", "x", 1] become parsed-action objects with offsets. */
function asm(items) {
  const code = [];
  const labels = new Map();
  const fixups = [];
  let off = 0;
  for (const it of items) {
    const [op, ...args] = it;
    if (op === "label") { labels.set(args[0], off); continue; }
    const a = { off, op, len: 1 };
    switch (op) {
      case "Push":
        a.values = args.map((v) => v === null ? { t: "null" } : v === undefined ? { t: "undef" } : typeof v === "string" ? { t: "str", v }
          : typeof v === "number" ? { t: "num", v } : typeof v === "boolean" ? { t: "bool", v } : v.r !== undefined ? { t: "reg", v: v.r } : { t: "const", v: v.c });
        break;
      case "If": case "Jump": fixups.push([a, args[0]]); a.branch = 0; break;
      case "StoreRegister": a.reg = args[0]; break;
      case "With": a.size = args[0]; break; // args[0] = number of following actions (each 1 byte here)
      case "Try": Object.assign(a, { hasCatch: true, hasFinally: !!args[0].finallyN, catchInReg: false, catchName: args[0].catchName, trySize: args[0].tryN, catchSize: args[0].catchN, finallySize: args[0].finallyN ?? 0 }); break;
      case "DefineFunction2": {
        const f = args[0];
        Object.assign(a, { name: f.name ?? "", params: f.params ?? [], regCount: f.regCount ?? 4, flags: { ...f.flags }, body: asm(f.body) });
        break;
      }
      case "DefineFunction": { const f = args[0]; Object.assign(a, { name: f.name ?? "", params: f.params ?? [], body: asm(f.body) }); break; }
      default: if (args.length) Object.assign(a, args[0]);
    }
    code.push(a);
    off += a.len;
  }
  for (const [a, label] of fixups) a.branch = labels.get(label) - (a.off + a.len);
  return { code, size: off };
}

// ---------- value semantics ----------
test("type conversion follows AS2 (SWF 7+) rules", () => {
  const { R } = setup();
  assert.equal(R.toNumber("0x1A"), 26);
  assert.ok(Number.isNaN(R.toNumber("")));
  assert.ok(Number.isNaN(R.toNumber(undefined)));
  assert.equal(R.toNumber(true), 1);
  assert.equal(R.toString(undefined), "undefined");
  assert.equal(R.toString(null), "null");
  assert.equal(numberToString(0.1 + 0.2), "0.3");
  assert.equal(R.toBoolean("0"), true);
  assert.equal(R.toBoolean(""), false);
  assert.equal(R.toBoolean(NaN), false);
});

test("equality and addition", () => {
  const { R } = setup();
  assert.equal(R.equals(null, undefined), true);
  assert.equal(R.equals("1", 1), true);
  assert.equal(R.equals(true, 1), true);
  assert.equal(R.equals(NaN, NaN), false);
  const o = R.newObject();
  assert.equal(R.equals(o, o), true);
  assert.equal(R.add("a", 1), "a1");
  assert.equal(R.add(1, 2), 3);
  assert.equal(R.add(undefined, "x"), "undefinedx");
  assert.equal(R.less("a", "b"), true);
  assert.equal(R.less(1, NaN), undefined);
});

test("primitive methods and arrays", () => {
  const { R } = setup();
  assert.equal(R.callMethod("abc", "toUpperCase", []), "ABC");
  assert.equal(R.callMethod("a,b,c", "split", [","]).length, 3);
  const arr = R.newArray([10, 9, 1]);
  R.callMethod(arr, "sort", [16]); // Array.NUMERIC
  assert.equal(R.callMethod(arr, "join", ["-"]), "1-9-10");
  assert.equal(R.toString(R.newArray([1, undefined])), "1,undefined");
  // AS arrays still work with JS iteration (spread) for native code.
  assert.deepEqual([...arr], [1, 9, 10]);
  const listener = R.newObject();
  R.callMethod(R.global.Key, "addListener", [listener]);
  R.callMethod(R.global.Key, "addListener", [listener]);
  assert.equal(R.getMember(R.global.Key, "_listeners").length, 1);
  assert.equal(R.callMethod(R.global.Key, "removeListener", [listener]), true);
});

// ---------- bytecode ----------
test("variables, arithmetic, loops", () => {
  const { run, traces } = setup();
  run([
    ["Push", "i", 0], ["SetVariable"], ["Push", "s", 0], ["SetVariable"],
    ["label", "L0"],
    ["Push", "i"], ["GetVariable"], ["Push", 4], ["Less2"], ["Not"], ["If", "L1"],
    ["Push", "s", "s"], ["GetVariable"], ["Push", "i"], ["GetVariable"], ["Add2"], ["SetVariable"],
    ["Push", "i", "i"], ["GetVariable"], ["Increment"], ["SetVariable"],
    ["Jump", "L0"],
    ["label", "L1"],
    ["Push", "s"], ["GetVariable"], ["Trace"],
    ["Push", "a", 1], ["Add2"], ["Trace"],
  ]);
  assert.deepEqual(traces, ["6", "a1"]);
});

test("functions with registers and CallFunction", () => {
  const { run, traces } = setup();
  run([
    ["DefineFunction2", { name: "sq", params: [{ reg: 1, name: "n" }], regCount: 2, body: [["Push", { r: 1 }, { r: 1 }], ["Multiply"], ["Return"]] }],
    ["Push", 7, 1, "sq"], ["CallFunction"], ["Trace"],
  ]);
  assert.deepEqual(traces, ["49"]);
});

test("a function called by name gets the timeline as `this`", () => {
  const { run, traces, clip } = setup();
  clip.as.tag = "timeline";
  run([
    ["DefineFunction", { name: "who", body: [["Push", "this"], ["GetVariable"], ["Push", "tag"], ["GetMember"], ["Return"]] }],
    ["Push", 0, "who"], ["CallFunction"], ["Trace"],
  ]);
  assert.deepEqual(traces, ["timeline"]);
});

test("classes: Extends, constructors and super calls", () => {
  const { run, traces } = setup();
  const thisSuper = { preloadThis: true, preloadSuper: true };
  run([
    // A = function () { this.v = "A"; }  A.prototype.hi = function () { return "hi " + this.v; }
    ["Push", "A"], ["DefineFunction2", { params: [], regCount: 2, flags: { preloadThis: true }, body: [["Push", { r: 1 }, "v", "A"], ["SetMember"]] }], ["SetVariable"],
    ["Push", "A"], ["GetVariable"], ["Push", "prototype"], ["GetMember"], ["Push", "hi"],
    ["DefineFunction2", { params: [], regCount: 2, flags: { preloadThis: true }, body: [["Push", "hi ", { r: 1 }, "v"], ["GetMember"], ["Add2"], ["Return"]] }], ["SetMember"],
    // B = function () { super(); this.w = 1; }  B extends A
    ["Push", "B"], ["DefineFunction2", { params: [], regCount: 3, flags: thisSuper, body: [["Push", 0, { r: 2 }, undefined], ["CallMethod"], ["Pop"], ["Push", { r: 1 }, "w", 1], ["SetMember"]] }], ["SetVariable"],
    ["Push", "B"], ["GetVariable"], ["Push", "A"], ["GetVariable"], ["Extends"],
    // B.prototype.hi = function () { return super.hi() + "!"; }
    ["Push", "B"], ["GetVariable"], ["Push", "prototype"], ["GetMember"], ["Push", "hi"],
    ["DefineFunction2", { params: [], regCount: 3, flags: thisSuper, body: [["Push", 0, { r: 2 }, "hi"], ["CallMethod"], ["Push", "!"], ["Add2"], ["Return"]] }], ["SetMember"],
    // b = new B(); trace(b.hi()); trace(b instanceof A); trace(b.w)
    ["Push", "b", 0, "B"], ["NewObject"], ["SetVariable"],
    ["Push", 0, "b"], ["GetVariable"], ["Push", "hi"], ["CallMethod"], ["Trace"],
    ["Push", "b"], ["GetVariable"], ["Push", "A"], ["GetVariable"], ["InstanceOf"], ["Trace"],
    ["Push", "b"], ["GetVariable"], ["Push", "w"], ["GetMember"], ["Trace"],
  ]);
  assert.deepEqual(traces, ["hi A!", "true", "1"]);
});

test("try/catch and with", () => {
  const { run, traces } = setup();
  run([
    ["Try", { catchName: "e", tryN: 2, catchN: 3 }],
    ["Push", "boom"], ["Throw"],
    ["Push", "e"], ["GetVariable"], ["Trace"],
    ["Push", "after"], ["Trace"],
    ["Push", "o", "k", 42, 1], ["InitObject"], ["SetVariable"],
    ["Push", "o"], ["GetVariable"], ["With", 3],
    ["Push", "k"], ["GetVariable"], ["Trace"],
  ]);
  assert.deepEqual(traces, ["boom", "after", "42"]);
});

test("runtime errors inside a block do not escape the player", () => {
  const { run, traces } = setup();
  const orig = console.warn; console.warn = () => {};
  try { run([["Push", "uncaught"], ["Throw"], ["Push", "never"], ["Trace"]]); } finally { console.warn = orig; }
  assert.deepEqual(traces, []);
});

// ---------- XML ----------
test("lenient XML parser accepts Flash-style markup", () => {
  const t = parseXmlLenient('<?xml version="1.0"?><menu><item label="A"type="radio" /><item label=\'B &amp; C\'>txt</ITEM></menu>');
  assert.equal(t.status, 0);
  const menu = t.children[0];
  assert.equal(menu.name, "menu");
  assert.deepEqual(menu.children[0].attrs, [["label", "A"], ["type", "radio"]]);
  assert.equal(menu.children[1].attrs[0][1], "B & C");
  assert.equal(menu.children[1].children[0].value, "txt");
  assert.equal(parseXmlLenient("<a><b></a>").status, -9);
});

test("XML class builds a node tree with links", () => {
  const { R } = setup();
  const xml = R.construct(R.global.XML, []);
  xml.ignoreWhite = true;
  R.callMethod(xml, "parseXML", ["<menu>\n  <m label=\"x\"/>\n  <m label=\"y\"/>\n</menu>"]);
  const menu = R.getMember(xml, "firstChild");
  assert.equal(R.getMember(menu, "nodeName"), "menu");
  assert.equal(R.getMember(menu, "childNodes").length, 2);
  const first = R.getMember(menu, "firstChild");
  assert.equal(R.getMember(R.getMember(first, "attributes"), "label"), "x");
  assert.equal(R.getMember(R.getMember(R.getMember(first, "nextSibling"), "attributes"), "label"), "y");
});
