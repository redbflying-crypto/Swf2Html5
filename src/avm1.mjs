// AVM1 (ActionScript 1/2) bytecode parser.
// Produces a flat list of actions with byte offsets; function bodies are nested.
import { Reader } from "./reader.mjs";

export const OPS = {
  0x00: "End", 0x04: "NextFrame", 0x05: "PrevFrame", 0x06: "Play", 0x07: "Stop", 0x08: "ToggleQuality", 0x09: "StopSounds",
  0x0a: "Add", 0x0b: "Subtract", 0x0c: "Multiply", 0x0d: "Divide", 0x0e: "Equals", 0x0f: "Less", 0x10: "And", 0x11: "Or",
  0x12: "Not", 0x13: "StringEquals", 0x14: "StringLength", 0x15: "StringExtract", 0x17: "Pop", 0x18: "ToInteger",
  0x1c: "GetVariable", 0x1d: "SetVariable", 0x20: "SetTarget2", 0x21: "StringAdd", 0x22: "GetProperty", 0x23: "SetProperty",
  0x24: "CloneSprite", 0x25: "RemoveSprite", 0x26: "Trace", 0x27: "StartDrag", 0x28: "EndDrag", 0x29: "StringLess",
  0x2a: "Throw", 0x2b: "CastOp", 0x2c: "ImplementsOp", 0x30: "RandomNumber", 0x31: "MBStringLength", 0x32: "CharToAscii",
  0x33: "AsciiToChar", 0x34: "GetTime", 0x35: "MBStringExtract", 0x36: "MBCharToAscii", 0x37: "MBAsciiToChar",
  0x3a: "Delete", 0x3b: "Delete2", 0x3c: "DefineLocal", 0x3d: "CallFunction", 0x3e: "Return", 0x3f: "Modulo",
  0x40: "NewObject", 0x41: "DefineLocal2", 0x42: "InitArray", 0x43: "InitObject", 0x44: "TypeOf", 0x45: "TargetPath",
  0x46: "Enumerate", 0x47: "Add2", 0x48: "Less2", 0x49: "Equals2", 0x4a: "ToNumber", 0x4b: "ToString", 0x4c: "PushDuplicate",
  0x4d: "StackSwap", 0x4e: "GetMember", 0x4f: "SetMember", 0x50: "Increment", 0x51: "Decrement", 0x52: "CallMethod",
  0x53: "NewMethod", 0x54: "InstanceOf", 0x55: "Enumerate2", 0x60: "BitAnd", 0x61: "BitOr", 0x62: "BitXor",
  0x63: "BitLShift", 0x64: "BitRShift", 0x65: "BitURShift", 0x66: "StrictEquals", 0x67: "Greater", 0x68: "StringGreater",
  0x69: "Extends",
  0x81: "GotoFrame", 0x83: "GetURL", 0x87: "StoreRegister", 0x88: "ConstantPool", 0x8a: "WaitForFrame", 0x8b: "SetTarget",
  0x8c: "GoToLabel", 0x8d: "WaitForFrame2", 0x8e: "DefineFunction2", 0x8f: "Try", 0x94: "With", 0x96: "Push",
  0x99: "Jump", 0x9a: "GetURL2", 0x9b: "DefineFunction", 0x9d: "If", 0x9e: "Call", 0x9f: "GotoFrame2",
};

// A parsed action block: { code: [ {off, op, args, len} ], end }
// Offsets are relative to the start of the block. Function bodies become {op:'DefineFunction', body:<block>}.
// The original bytes are kept on the block as a non-enumerable `bytes` property, so the build
// step can store compact bytecode instead of the decoded JSON form.
export function parseActions(buf, start = 0, end = buf.length) {
  const block = parseBlock(buf, start, end);
  Object.defineProperty(block, "bytes", { value: buf.subarray(start, end), enumerable: false });
  return block;
}

/** Decode a base64 bytecode string (as written by the build step) into a block. Browser and Node. */
export function parseActionsBase64(s) {
  const bin = atob(s);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return parseActions(bytes, 0, bytes.length);
}

/** Encode a parsed block's original bytecode as base64. */
export function actionsToBase64(block) {
  const b = block.bytes;
  if (!b) throw new Error("block has no original bytes");
  let s = "";
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
}

function parseBlock(buf, start, end) {
  const code = [];
  let p = start;
  while (p < end) {
    const off = p - start;
    const op = buf[p++];
    if (op === 0) { code.push({ off, op: "End" }); break; }
    let len = 0;
    if (op >= 0x80) { len = buf[p] | (buf[p + 1] << 8); p += 2; }
    const r = new Reader(buf, p, p + len);
    const a = { off, op: OPS[op] ?? `Op_${op.toString(16)}` };
    switch (op) {
      case 0x81: a.frame = r.u16(); break;
      case 0x83: a.url = r.str(); a.target = r.str(); break;
      case 0x87: a.reg = r.u8(); break;
      case 0x88: { const n = r.u16(); a.pool = []; for (let i = 0; i < n; i++) a.pool.push(r.str()); break; }
      case 0x8a: a.frame = r.u16(); a.skip = r.u8(); break;
      case 0x8b: case 0x8c: a.name = r.str(); break;
      case 0x8d: a.skip = r.u8(); break;
      case 0x96: {
        a.values = [];
        while (r.pos < r.end) {
          const ty = r.u8();
          switch (ty) {
            case 0: a.values.push({ t: "str", v: r.str() }); break;
            case 1: a.values.push({ t: "num", v: r.f32() }); break;
            case 2: a.values.push({ t: "null" }); break;
            case 3: a.values.push({ t: "undef" }); break;
            case 4: a.values.push({ t: "reg", v: r.u8() }); break;
            case 5: a.values.push({ t: "bool", v: r.u8() !== 0 }); break;
            case 6: a.values.push({ t: "num", v: r.f64swf() }); break;
            case 7: a.values.push({ t: "num", v: r.s32() }); break;
            case 8: a.values.push({ t: "const", v: r.u8() }); break;
            case 9: a.values.push({ t: "const", v: r.u16() }); break;
            default: throw new Error("Bad push type " + ty);
          }
        }
        break;
      }
      case 0x99: case 0x9d: a.branch = r.s16(); break;
      case 0x9a: { const f = r.u8(); a.method = f & 3; a.loadTarget = !!(f & 64); a.loadVariables = !!(f & 128); break; }
      case 0x9f: { const f = r.u8(); a.play = !!(f & 1); if (f & 2) a.sceneBias = r.u16(); break; }
      case 0x9b: {
        a.name = r.str(); const n = r.u16(); a.params = []; for (let i = 0; i < n; i++) a.params.push(r.str());
        const size = r.u16();
        a.body = parseBlock(buf, p + len, p + len + size);
        p += size; // body follows header
        break;
      }
      case 0x8e: {
        a.name = r.str(); const n = r.u16(); a.regCount = r.u8();
        const f1 = r.u8(), f2 = r.u8();
        a.flags = { preloadParent: !!(f1 & 128), preloadRoot: !!(f1 & 64), suppressSuper: !!(f1 & 32), preloadSuper: !!(f1 & 16), suppressArguments: !!(f1 & 8), preloadArguments: !!(f1 & 4), suppressThis: !!(f1 & 2), preloadThis: !!(f1 & 1), preloadGlobal: !!(f2 & 1) };
        a.params = []; for (let i = 0; i < n; i++) { const reg = r.u8(); a.params.push({ reg, name: r.str() }); }
        const size = r.u16();
        a.body = parseBlock(buf, p + len, p + len + size);
        p += size;
        break;
      }
      case 0x94: { const size = r.u16(); a.size = size; break; } // with body is inline; handled by decompiler using offsets
      case 0x8f: {
        const f = r.u8(); a.catchInReg = !!(f & 4); a.hasFinally = !!(f & 2); a.hasCatch = !!(f & 1);
        a.trySize = r.u16(); a.catchSize = r.u16(); a.finallySize = r.u16();
        if (a.catchInReg) a.catchReg = r.u8(); else a.catchName = r.str();
        break;
      }
      default: break;
    }
    p += len;
    a.len = p - start - off;
    code.push(a);
  }
  return { code, size: p - start };
}

// Plain-text disassembly (for inspection / documentation).
export function disasm(block, indent = "", pool = null) {
  const out = [];
  for (const a of block.code) {
    let s = `${indent}${String(a.off).padStart(5)}: ${a.op}`;
    if (a.op === "ConstantPool") { pool = a.pool; s += ` [${a.pool.length}] ${a.pool.map((x) => JSON.stringify(x)).join(", ")}`; }
    else if (a.op === "Push") s += " " + a.values.map((v) => fmtVal(v, pool)).join(", ");
    else if (a.op === "If" || a.op === "Jump") s += ` -> ${a.off + a.len + a.branch}`;
    else if (a.op === "DefineFunction" || a.op === "DefineFunction2") {
      s += ` ${a.name || "<anon>"}(${a.params.map((p) => (typeof p === "string" ? p : `r${p.reg}:${p.name}`)).join(", ")})`;
      out.push(s);
      out.push(disasm(a.body, indent + "    ", pool));
      continue;
    } else {
      const extra = { ...a }; delete extra.off; delete extra.op; delete extra.len;
      if (Object.keys(extra).length) s += " " + JSON.stringify(extra);
    }
    out.push(s);
  }
  return out.join("\n");
}
function fmtVal(v, pool) {
  switch (v.t) {
    case "str": return JSON.stringify(v.v);
    case "num": return String(v.v);
    case "null": return "null";
    case "undef": return "undefined";
    case "reg": return `r${v.v}`;
    case "bool": return String(v.v);
    case "const": return pool && pool[v.v] !== undefined ? `c${v.v}:${JSON.stringify(pool[v.v])}` : `c${v.v}`;
  }
}
