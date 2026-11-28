// AVM1 interpreter: executes ActionScript 1/2 bytecode (as produced by the swf2html5 build step).
//
// AS objects are plain JS objects whose prototype chain mirrors the AS one (rooted in a
// null-prototype Object.prototype, so no JS built-ins leak). AS functions are JS functions,
// which lets native code call AS callbacks directly. Display objects expose an AS object
// linked through the DO symbol; member lookup on them checks own properties, child instance
// names and display properties (_x, _alpha...) before the prototype chain, like Flash Player.

export const DO = Symbol("displayObject");
export const CODE = Symbol("as2function");
export const PRIM = Symbol("primitiveValue");
export const SUPER = Symbol("superObject");
export const CLASSNAME = Symbol("nativeClass");

export class ASThrow extends Error {
  constructor(value) { super("ActionScript exception"); this.value = value; }
}

const PROP_NAMES = ["_x", "_y", "_xscale", "_yscale", "_currentframe", "_totalframes", "_alpha", "_visible", "_width", "_height",
  "_rotation", "_target", "_framesloaded", "_name", "_droptarget", "_url", "_highquality", "_focusrect", "_soundbuftime", "_quality", "_xmouse", "_ymouse"];
export const DISPLAY_PROPS = new Set([...PROP_NAMES, "_parent", "_root", "_lockroot"]);

export function defineHidden(obj, name, value) {
  Object.defineProperty(obj, name, { value, writable: true, enumerable: false, configurable: true });
}

/** Holds the AS global environment and value semantics. */
export class Realm {
  constructor(player) {
    this.player = player;
    this.OP = Object.create(null);           // Object.prototype
    this.FP = Object.create(this.OP);        // Function.prototype
    this.global = Object.create(this.OP);    // _global
    this.startTime = Date.now();
    this.interfaces = new WeakMap();         // constructor -> [interfaces]
  }

  // ---------- object creation ----------
  newObject(proto = this.OP) { return Object.create(proto); }
  newArray(items = []) { const a = items.slice(); Object.setPrototypeOf(a, this.AP); return a; }
  /** Wrap a JS implementation as an AS function. */
  native(impl, proto) {
    const f = function (...args) { return impl.apply(this, args); };
    this.initFunction(f, proto);
    return f;
  }
  initFunction(f, proto) {
    Object.setPrototypeOf(f, this.FP);
    delete f.name; delete f.length;
    const p = proto ?? Object.create(this.OP);
    f.prototype = p;
    defineHidden(p, "constructor", f);
    Object.defineProperty(f, "prototype", { enumerable: false });
    return f;
  }
  /** Install methods on an object as hidden (DontEnum) native functions. */
  methods(obj, table) {
    for (const [k, fn] of Object.entries(table)) defineHidden(obj, k, this.native(fn));
  }

  // ---------- type predicates / conversion ----------
  isObject(v) { return v !== null && (typeof v === "object" || typeof v === "function"); }
  displayOf(v) { return this.isObject(v) ? v[DO] : undefined; }

  typeOf(v) {
    if (v === undefined) return "undefined";
    if (v === null) return "null";
    const t = typeof v;
    if (t === "function") return "function";
    if (t !== "object") return t;
    const d = v[DO];
    if (d && d.kind === "movieclip") return "movieclip";
    return "object";
  }

  toPrimitive(v, hint) {
    if (!this.isObject(v)) return v;
    if (PRIM in v) return v[PRIM];
    if (v[CLASSNAME] === "Date" && hint !== "number") return this.toString(v);
    const valueOf = this.getMember(v, "valueOf");
    if (typeof valueOf === "function") {
      const r = Reflect.apply(valueOf, v, []);
      if (!this.isObject(r)) return r;
    }
    if (v[DO]) return this.toString(v);
    const ts = this.getMember(v, "toString");
    if (typeof ts === "function") { const r = Reflect.apply(ts, v, []); if (!this.isObject(r)) return r; }
    return this.toString(v);
  }

  toNumber(v) {
    switch (typeof v) {
      case "number": return v;
      case "boolean": return v ? 1 : 0;
      case "undefined": return NaN;
      case "string": {
        const s = v.trim();
        if (s === "") return NaN;
        if (/^-?0x[0-9a-f]+$/i.test(s)) return s[0] === "-" ? -parseInt(s.slice(3), 16) : parseInt(s.slice(2), 16);
        return Number(s);
      }
      default:
        if (v === null) return NaN;
        if (v[DO]) return NaN;
        { const p = this.toPrimitive(v, "number"); return this.isObject(p) ? NaN : this.toNumber(p); }
    }
  }

  toString(v) {
    switch (typeof v) {
      case "string": return v;
      case "number": return numberToString(v);
      case "boolean": return v ? "true" : "false";
      case "undefined": return "undefined";
      case "function": {
        const ts = this.getMember(v, "toString");
        if (typeof ts === "function" && ts !== this.OP.toString) { const r = Reflect.apply(ts, v, []); if (!this.isObject(r)) return this.toString(r); }
        return "[type Function]";
      }
      default: {
        if (v === null) return "null";
        if (PRIM in v) return this.toString(v[PRIM]);
        const d = v[DO];
        if (d && d.kind !== "textfield" && !Object.hasOwn(v, "toString")) return d.targetPath();
        const ts = this.getMember(v, "toString");
        if (typeof ts === "function") {
          const r = Reflect.apply(ts, v, []);
          if (!this.isObject(r)) return this.toString(r);
        }
        return "[object Object]";
      }
    }
  }

  toBoolean(v) {
    switch (typeof v) {
      case "boolean": return v;
      case "number": return v !== 0 && !Number.isNaN(v);
      case "string": return v.length > 0;
      case "undefined": return false;
      default: return v !== null;
    }
  }
  toInt32(v) { const n = this.toNumber(v); return Number.isFinite(n) ? n | 0 : 0; }

  equals(a, b) {
    if (a === undefined || a === null) return b === undefined || b === null;
    if (b === undefined || b === null) return false;
    const ta = typeof a, tb = typeof b;
    const objA = this.isObject(a), objB = this.isObject(b);
    if (objA && objB) return a === b;
    if (objA) return this.equals(this.toPrimitive(a), b);
    if (objB) return this.equals(a, this.toPrimitive(b));
    if (ta === tb) return a === b;
    if (ta === "boolean") return this.equals(a ? 1 : 0, b);
    if (tb === "boolean") return this.equals(a, b ? 1 : 0);
    return this.toNumber(a) === this.toNumber(b);
  }
  less(a, b) {
    const pa = this.toPrimitive(a, "number"), pb = this.toPrimitive(b, "number");
    if (typeof pa === "string" && typeof pb === "string") return pa < pb;
    const na = this.toNumber(pa), nb = this.toNumber(pb);
    if (Number.isNaN(na) || Number.isNaN(nb)) return undefined;
    return na < nb;
  }
  add(a, b) {
    const pa = this.toPrimitive(a), pb = this.toPrimitive(b);
    if (typeof pa === "string" || typeof pb === "string") return this.toString(pa) + this.toString(pb);
    return this.toNumber(pa) + this.toNumber(pb);
  }
  instanceOf(obj, ctor) {
    if (!this.isObject(obj) || !this.isObject(ctor)) return false;
    const proto = ctor.prototype;
    for (let p = Object.getPrototypeOf(obj); p; p = Object.getPrototypeOf(p)) {
      if (p === proto) return true;
      const c = p.constructor ?? p.__constructor__;
      if (c && this.interfaces.get(c)?.some((i) => i === ctor)) return true;
    }
    for (let p = obj; p; p = Object.getPrototypeOf(p)) {
      const c = Object.hasOwn(p, "__constructor__") ? p.__constructor__ : undefined;
      if (c && this.implementsIface(c, ctor)) return true;
    }
    return false;
  }
  implementsIface(c, iface) {
    const list = this.interfaces.get(c);
    return !!list && list.some((i) => i === iface || this.implementsIface(i, iface));
  }

  // ---------- members ----------
  /** Property lookup with AS semantics (primitives, display objects, __proto__). */
  getMember(obj, name) {
    if (obj === undefined || obj === null) return undefined;
    name = typeof name === "string" ? name : this.toString(name);
    switch (typeof obj) {
      case "string": return name === "length" ? obj.length : this.SP?.[name];
      case "number": return this.NP?.[name];
      case "boolean": return this.BP?.[name];
    }
    if (obj[SUPER]) return this.superGet(obj, name);
    if (name === "__proto__") return Object.getPrototypeOf(obj) ?? undefined;
    if (Object.hasOwn(obj, name)) return obj[name];
    const d = obj[DO];
    if (d) {
      const child = d.childByName?.(name);
      if (child) return child.as;
      const lower = name.toLowerCase();
      if (DISPLAY_PROPS.has(lower) || /^_level\d+$/.test(lower)) return d.getProp(lower);
      const v = d.getExtra?.(name);
      if (v !== undefined) return v;
    }
    const v = obj[name];
    return typeof v === "symbol" ? undefined : v;
  }
  hasProperty(obj, name) {
    if (!this.isObject(obj)) return false;
    if (name === "__proto__") return true;
    if (name in obj) return true;
    const d = obj[DO];
    if (d) {
      if (d.childByName?.(name)) return true;
      const lower = name.toLowerCase();
      if (DISPLAY_PROPS.has(lower) || /^_level\d+$/.test(lower)) return true;
      if (d.getExtra?.(name) !== undefined) return true;
    }
    return false;
  }
  setMember(obj, name, value) {
    if (!this.isObject(obj)) return;
    name = typeof name === "string" ? name : this.toString(name);
    if (name === "__proto__") { if (this.isObject(value) || value === null) Object.setPrototypeOf(obj, value); return; }
    const d = obj[DO];
    if (d) {
      const lower = name.toLowerCase();
      if (DISPLAY_PROPS.has(lower) && lower !== "_parent" && lower !== "_root") { d.setProp(lower, value); return; }
      if (d.setExtra?.(name, value)) return;
    }
    // Plain assignment honours inherited getter/setter pairs created by addProperty.
    const desc = findDescriptor(obj, name);
    if (desc && !desc.writable && !desc.set && "value" in desc) {
      if (Object.hasOwn(obj, name)) return; // read-only own property
      Object.defineProperty(obj, name, { value, writable: true, enumerable: true, configurable: true });
      return;
    }
    obj[name] = value;
    if (d && name === "onEnterFrame") d.player?.noteEnterFrame?.(d);
  }
  deleteMember(obj, name) {
    if (!this.isObject(obj)) return false;
    const desc = Object.getOwnPropertyDescriptor(obj, name);
    if (!desc) return false;
    if (desc.configurable === false) return false;
    return delete obj[name];
  }
  enumerate(obj) {
    if (!this.isObject(obj)) return [];
    const names = [];
    for (const k in obj) names.push(k);
    const d = obj[DO];
    if (d?.childNames) for (const n of d.childNames()) if (!names.includes(n)) names.push(n);
    return names.reverse(); // Flash enumerates most recently added first
  }

  // ---------- super ----------
  makeSuper(thisObj, home) {
    let proto = null;
    if (this.isObject(home)) proto = Object.getPrototypeOf(home);
    else if (this.isObject(thisObj)) proto = Object.getPrototypeOf(Object.getPrototypeOf(thisObj) ?? this.OP);
    return { [SUPER]: true, thisObj, proto };
  }
  superGet(s, name) {
    if (!s.proto) return undefined;
    if (name === "__proto__") return Object.getPrototypeOf(s.proto);
    return s.proto[name];
  }

  // ---------- calls ----------
  /** Call an AS value as function. `home` = prototype the method was found on (for super). */
  call(fn, thisObj, args, home) {
    if (typeof fn !== "function") return undefined;
    if (fn[CODE]) return this.avm.invoke(fn, thisObj, args, home);
    return Reflect.apply(fn, thisObj, args);
  }
  callMethod(obj, name, args) {
    if (obj?.[SUPER]) {
      const s = obj;
      if (name === undefined || name === "") {
        // super(...) : call the parent constructor
        const ctor = s.proto?.__constructor__ ?? s.proto?.constructor;
        return this.call(ctor, s.thisObj, args, s.proto);
      }
      const { value, owner } = lookupWithOwner(s.proto, name);
      return this.call(value, s.thisObj, args, owner);
    }
    if (name === undefined || name === "") return this.call(obj, undefined, args);
    if (typeof obj === "string" || typeof obj === "number" || typeof obj === "boolean") {
      return this.call(this.getMember(obj, name), obj, args);
    }
    if (!this.isObject(obj)) return undefined;
    let fn, owner;
    if (Object.hasOwn(obj, name)) fn = obj[name];
    else {
      fn = this.getMember(obj, name);
      if (typeof fn === "function" && !(obj[DO] && obj[DO].childByName?.(name))) owner = lookupWithOwner(obj, name).owner;
    }
    if (typeof fn !== "function") {
      if (this.player?.debug) console.warn(`[AS] ${this.toString(name)} is not a function on`, obj);
      return undefined;
    }
    return this.call(fn, obj, args, owner);
  }
  /** `new ctor(args)`. */
  construct(ctor, args) {
    if (typeof ctor !== "function") return undefined;
    if (ctor.construct) return ctor.construct(args);
    const proto = this.isObject(ctor.prototype) ? ctor.prototype : this.OP;
    const obj = Object.create(proto);
    defineHidden(obj, "__constructor__", ctor);
    if (this.player?.version >= 6 || true) defineHidden(obj, "constructor", ctor);
    const r = this.call(ctor, obj, args, proto);
    return this.isObject(r) && !ctor[CODE] ? r : obj;
  }
}

function lookupWithOwner(obj, name) {
  for (let p = obj; p; p = Object.getPrototypeOf(p)) {
    if (Object.hasOwn(p, name)) return { value: p[name], owner: p };
  }
  return { value: undefined, owner: undefined };
}
function findDescriptor(obj, name) {
  for (let p = obj; p; p = Object.getPrototypeOf(p)) {
    const d = Object.getOwnPropertyDescriptor(p, name);
    if (d) return d;
  }
  return undefined;
}

/** Number formatting as in Flash Player (close to ECMAScript). */
export function numberToString(n) {
  if (Number.isNaN(n)) return "NaN";
  if (n === Infinity) return "Infinity";
  if (n === -Infinity) return "-Infinity";
  if (Object.is(n, -0)) return "0";
  if (Number.isInteger(n) && Math.abs(n) < 1e15) return String(n);
  // Flash prints 15 significant digits.
  let s = String(Number(n.toPrecision(15)));
  if (s.includes("e")) s = s.replace(/e\+?/, "e+").replace("e+-", "e-");
  return s;
}

// =====================================================================================
// Interpreter
// =====================================================================================

const offsetMaps = new WeakMap();
function offsetIndex(block) {
  let m = offsetMaps.get(block);
  if (!m) { m = new Map(); block.code.forEach((a, i) => m.set(a.off, i)); m.set(block.size ?? Infinity, block.code.length); offsetMaps.set(block, m); }
  return m;
}
function indexAt(block, off) {
  const m = offsetIndex(block);
  if (m.has(off)) return m.get(off);
  // Jump into the middle of nowhere: find the first action at or after the offset.
  const i = block.code.findIndex((a) => a.off >= off);
  return i < 0 ? block.code.length : i;
}

export class AVM1 {
  constructor(realm, player) {
    this.realm = realm;
    this.player = player;
    realm.avm = this;
    this.globalScope = { obj: realm.global, kind: "global", parent: null };
    this.maxSteps = 5_000_000;
  }

  targetScope(clip) { return { obj: clip.as, kind: "target", parent: this.globalScope }; }

  /** Run a top-level action block (frame script, button/clip event) on a clip. */
  runBlock(block, clip, { thisObj, pool = null } = {}) {
    if (!block) return undefined;
    const ctx = {
      scope: this.targetScope(clip), target: clip, baseTarget: clip, thisObj: thisObj ?? clip.as,
      regs: [undefined, undefined, undefined, undefined], pool, stack: [], home: undefined, args: null, isFunction: false,
    };
    try {
      return this.exec(block, ctx, 0, Infinity).value;
    } catch (e) {
      this.report(e, clip);
      return undefined;
    }
  }

  report(e, clip) {
    if (e instanceof ASThrow) console.warn("[AS] uncaught exception:", this.realm.toString(e.value), "in", clip?.targetPath?.());
    else console.error("[AS runtime error]", e, "in", clip?.targetPath?.());
  }

  /** Invoke an AS bytecode function. */
  invoke(fn, thisObj, args, home) {
    const R = this.realm;
    const def = fn[CODE];
    const activation = Object.create(null);
    const scope = { obj: activation, kind: "local", parent: def.scope };
    let target = def.target;
    // Timeline replaced by loadMovie since the function was defined: its target is gone.
    if (target && def.targetAs && target.as !== def.targetAs) target = null;
    if (target?.removed && thisObj?.[DO]) target = thisObj[DO];
    const ctx = { scope, target, baseTarget: target, thisObj, regs: null, pool: def.pool, stack: [], home, args, isFunction: true, callee: fn };
    const argsArr = () => {
      const a = R.newArray(args);
      defineHidden(a, "callee", fn);
      defineHidden(a, "caller", undefined);
      return a;
    };
    if (def.v2) {
      const regs = new Array(Math.max(def.regCount, 1)).fill(undefined);
      let r = 1;
      const f = def.flags;
      if (f.preloadThis) regs[r++] = thisObj;
      if (f.preloadArguments) regs[r++] = argsArr();
      if (f.preloadSuper) regs[r++] = R.makeSuper(thisObj, home);
      if (f.preloadRoot) regs[r++] = target?.root()?.as;
      if (f.preloadParent) regs[r++] = target?.parent?.as;
      if (f.preloadGlobal) regs[r++] = R.global;
      if (!f.suppressArguments && !f.preloadArguments) activation.arguments = argsArr();
      if (!f.suppressSuper && !f.preloadSuper) activation.super = R.makeSuper(thisObj, home);
      def.params.forEach((p, i) => {
        if (p.reg) regs[p.reg] = args[i];
        else activation[p.name] = args[i];
      });
      ctx.regs = regs;
    } else {
      ctx.regs = [undefined, undefined, undefined, undefined];
      activation.arguments = argsArr();
      activation.super = R.makeSuper(thisObj, home);
      def.params.forEach((p, i) => { activation[p] = args[i]; });
    }
    activation.this = thisObj;
    if (this.depth > 250) throw new ASThrow("Stack overflow (recursion too deep)");
    this.depth = (this.depth ?? 0) + 1;
    try {
      return this.exec(def.block, ctx, 0, Infinity).value;
    } finally { this.depth--; }
  }

  makeFunction(a, ctx) {
    const R = this.realm;
    const def = { block: a.body, params: a.params, v2: a.op === "DefineFunction2", regCount: a.regCount, flags: a.flags, scope: ctx.scope, target: ctx.target, targetAs: ctx.target?.as, pool: ctx.pool, name: a.name };
    const f = function (...args) { return R.avm.invoke(f, this, args, undefined); };
    f[CODE] = def;
    R.initFunction(f);
    return f;
  }

  // ---------- variables ----------
  getVariable(ctx, name) {
    const R = this.realm;
    name = R.toString(name);
    if (/[:/]/.test(name) || (name.includes(".") && !/^\.+$/.test(name))) return this.getPathVariable(ctx, name);
    const special = this.specialName(ctx, name);
    if (special !== NOT_SPECIAL) return special;
    for (let s = ctx.scope; s; s = s.parent) {
      if (s.kind === "local" ? name in s.obj : R.hasProperty(s.obj, name)) return s.kind === "local" ? s.obj[name] : R.getMember(s.obj, name);
    }
    return undefined;
  }
  /** Resolve a function name for CallFunction: returns the value and the object it was found on. */
  lookupCallable(ctx, name) {
    const R = this.realm;
    name = R.toString(name);
    if (/[:/.]/.test(name)) return { value: this.getVariable(ctx, name), thisObj: undefined };
    const special = this.specialName(ctx, name);
    if (special !== NOT_SPECIAL) return { value: special, thisObj: undefined };
    for (let s = ctx.scope; s; s = s.parent) {
      if (s.kind === "local") { if (name in s.obj) return { value: s.obj[name], thisObj: undefined }; continue; }
      if (R.hasProperty(s.obj, name)) return { value: R.getMember(s.obj, name), thisObj: s.kind === "global" ? undefined : s.obj };
    }
    return { value: undefined, thisObj: undefined };
  }
  specialName(ctx, name) {
    switch (name) {
      case "this": return ctx.thisObj ?? ctx.target?.as;
      case "_global": return this.realm.global;
      case "_root": return ctx.target?.root()?.as;
      case "_parent": return ctx.target?.parent?.as;
      case "true": return NOT_SPECIAL;
    }
    const m = /^_level(\d+)$/.exec(name);
    if (m) return this.player.level(Number(m[1]))?.as;
    return NOT_SPECIAL;
  }
  getPathVariable(ctx, path) {
    const R = this.realm;
    const colon = path.lastIndexOf(":");
    if (colon >= 0) {
      const clip = this.resolveTarget(ctx, path.slice(0, colon));
      return clip ? R.getMember(clip.as, path.slice(colon + 1)) : undefined;
    }
    if (path.includes("/")) return this.resolveTarget(ctx, path)?.as;
    // Dot path: first segment is a variable, the rest are members.
    const parts = path.split(".");
    let v = this.getVariable(ctx, parts[0]);
    for (let i = 1; i < parts.length && v !== undefined; i++) v = R.getMember(v, parts[i]);
    return v;
  }
  setVariable(ctx, name, value) {
    const R = this.realm;
    name = R.toString(name);
    const colon = name.lastIndexOf(":");
    if (colon >= 0) {
      const clip = this.resolveTarget(ctx, name.slice(0, colon));
      if (clip) R.setMember(clip.as, name.slice(colon + 1), value);
      return;
    }
    if (name.includes(".") && !/^\.+$/.test(name)) {
      const i = name.lastIndexOf(".");
      const obj = this.getPathVariable(ctx, name.slice(0, i));
      if (R.isObject(obj)) R.setMember(obj, name.slice(i + 1), value);
      return;
    }
    for (let s = ctx.scope; s; s = s.parent) {
      if (s.kind === "local") { if (name in s.obj) { s.obj[name] = value; return; } continue; }
      if (s.kind === "target" || !s.parent || R.hasProperty(s.obj, name)) { R.setMember(s.obj, name, value); return; }
    }
  }
  defineLocal(ctx, name, value) {
    const s = ctx.isFunction ? ctx.scope : null;
    let local = s;
    while (local && local.kind !== "local") local = local.parent;
    if (local) local.obj[name] = value;
    else if (ctx.target) this.realm.setMember(ctx.target.as, name, value);
  }

  /** Resolve a target path ("_root.a.b", "/a/b", "../x", "a") relative to ctx.target. */
  resolveTarget(ctx, path) {
    const R = this.realm;
    if (R.isObject(path)) return path[DO] ?? null;
    path = R.toString(path);
    let clip = ctx.target;
    if (!clip) return null;
    if (path === "") return clip;
    if (path.startsWith("/")) { clip = clip.root(); path = path.slice(1); }
    const parts = path.split(/[/.]/).filter((p, i, a) => p !== "" || (i > 0 && a[i - 1] === ""));
    for (let i = 0; i < parts.length; i++) {
      const p = parts[i];
      if (!clip) return null;
      if (p === "" ) { clip = clip.parent; continue; } // ".." split by "." yields empty segment
      if (p === "..") { clip = clip.parent; continue; }
      if (p === "_root") { clip = clip.root(); continue; }
      if (p === "_parent") { clip = clip.parent; continue; }
      if (p === "this") continue;
      const lv = /^_level(\d+)$/.exec(p);
      if (lv) { clip = this.player.level(Number(lv[1])); continue; }
      let next = clip.childByName?.(p);
      if (!next && i === 0) {
        const v = this.getVariable(ctx, p);
        next = R.displayOf(v);
      }
      if (!next) { const v = R.getMember(clip.as, p); next = R.displayOf(v); }
      clip = next ?? null;
    }
    return clip;
  }

  // ---------- execution ----------
  /**
   * Execute actions of `block` from index `start` until an offset >= endOff.
   * Returns { value } on return/end, or { jump: off } for a jump leaving [startOff, endOff).
   */
  exec(block, ctx, start, endOff, startOff = block.code[start]?.off ?? 0) {
    const R = this.realm;
    const code = block.code;
    const st = ctx.stack;
    const pop = () => (st.length ? st.pop() : undefined);
    let i = start;
    let steps = 0;
    while (i < code.length) {
      const a = code[i];
      if (a.off >= endOff) return { jump: a.off };
      if (++steps > this.maxSteps) throw new Error("Script ran too long (possible infinite loop)");
      const next = a.off + a.len;
      switch (a.op) {
        case "End": return { value: undefined };
        // ----- stack / values -----
        case "Push":
          for (const v of a.values) {
            switch (v.t) {
              case "str": st.push(v.v); break;
              case "num": st.push(v.v); break;
              case "null": st.push(null); break;
              case "undef": st.push(undefined); break;
              case "reg": st.push(ctx.regs[v.v]); break;
              case "bool": st.push(v.v); break;
              case "const": st.push(ctx.pool ? ctx.pool[v.v] : undefined); break;
            }
          }
          break;
        case "Pop": pop(); break;
        case "PushDuplicate": { const v = st.length ? st[st.length - 1] : undefined; st.push(v); break; }
        case "StackSwap": { const x = pop(), y = pop(); st.push(x, y); break; }
        case "ConstantPool": ctx.pool = a.pool; break;
        case "StoreRegister": ctx.regs[a.reg] = st.length ? st[st.length - 1] : undefined; break;
        // ----- arithmetic -----
        case "Add": { const b = pop(), x = pop(); st.push(R.toNumber(x) + R.toNumber(b)); break; }
        case "Subtract": { const b = pop(), x = pop(); st.push(R.toNumber(x) - R.toNumber(b)); break; }
        case "Multiply": { const b = pop(), x = pop(); st.push(R.toNumber(x) * R.toNumber(b)); break; }
        case "Divide": { const b = pop(), x = pop(); st.push(R.toNumber(x) / R.toNumber(b)); break; }
        case "Modulo": { const b = pop(), x = pop(); st.push(R.toNumber(x) % R.toNumber(b)); break; }
        case "Add2": { const b = pop(), x = pop(); st.push(R.add(x, b)); break; }
        case "Increment": st.push(R.toNumber(pop()) + 1); break;
        case "Decrement": st.push(R.toNumber(pop()) - 1); break;
        case "ToInteger": { const n = R.toNumber(pop()); st.push(Number.isFinite(n) ? Math.trunc(n) : (Number.isNaN(n) ? 0 : n)); break; }
        case "ToNumber": st.push(R.toNumber(pop())); break;
        case "ToString": st.push(R.toString(pop())); break;
        case "BitAnd": { const b = pop(), x = pop(); st.push(R.toInt32(x) & R.toInt32(b)); break; }
        case "BitOr": { const b = pop(), x = pop(); st.push(R.toInt32(x) | R.toInt32(b)); break; }
        case "BitXor": { const b = pop(), x = pop(); st.push(R.toInt32(x) ^ R.toInt32(b)); break; }
        case "BitLShift": { const b = pop(), x = pop(); st.push(R.toInt32(x) << (R.toInt32(b) & 31)); break; }
        case "BitRShift": { const b = pop(), x = pop(); st.push(R.toInt32(x) >> (R.toInt32(b) & 31)); break; }
        case "BitURShift": { const b = pop(), x = pop(); st.push(R.toInt32(x) >>> (R.toInt32(b) & 31)); break; }
        // ----- comparison / logic -----
        case "Equals": { const b = pop(), x = pop(); st.push(R.toNumber(x) === R.toNumber(b)); break; }
        case "Less": { const b = pop(), x = pop(); st.push(R.toNumber(x) < R.toNumber(b)); break; }
        case "Equals2": { const b = pop(), x = pop(); st.push(R.equals(x, b)); break; }
        case "StrictEquals": { const b = pop(), x = pop(); st.push(x === b || (Number.isNaN(x) && false)); break; }
        case "Less2": { const b = pop(), x = pop(); st.push(R.less(x, b)); break; }
        case "Greater": { const b = pop(), x = pop(); st.push(R.less(b, x)); break; }
        case "And": { const b = pop(), x = pop(); st.push(R.toBoolean(x) && R.toBoolean(b)); break; }
        case "Or": { const b = pop(), x = pop(); st.push(R.toBoolean(x) || R.toBoolean(b)); break; }
        case "Not": st.push(!R.toBoolean(pop())); break;
        case "StringEquals": { const b = pop(), x = pop(); st.push(R.toString(x) === R.toString(b)); break; }
        case "StringLess": { const b = pop(), x = pop(); st.push(R.toString(x) < R.toString(b)); break; }
        case "StringGreater": { const b = pop(), x = pop(); st.push(R.toString(x) > R.toString(b)); break; }
        case "StringAdd": { const b = pop(), x = pop(); st.push(R.toString(x) + R.toString(b)); break; }
        case "StringLength": case "MBStringLength": st.push(R.toString(pop()).length); break;
        case "StringExtract": case "MBStringExtract": {
          const count = R.toInt32(pop()), index = R.toInt32(pop()), s = R.toString(pop());
          st.push(s.substr(Math.max(0, index - 1), count < 0 ? undefined : count));
          break;
        }
        case "CharToAscii": case "MBCharToAscii": { const s = R.toString(pop()); st.push(s.length ? s.charCodeAt(0) : 0); break; }
        case "AsciiToChar": case "MBAsciiToChar": st.push(String.fromCharCode(R.toInt32(pop()))); break;
        case "TypeOf": st.push(R.typeOf(pop())); break;
        case "InstanceOf": { const c = pop(), o = pop(); st.push(R.instanceOf(o, c)); break; }
        case "CastOp": { const o = pop(), c = pop(); st.push(R.instanceOf(o, c) ? o : null); break; }
        case "ImplementsOp": {
          const c = pop(); const n = R.toInt32(pop()); const list = [];
          for (let k = 0; k < n; k++) list.push(pop());
          R.interfaces.set(c, list);
          break;
        }
        case "Extends": {
          const sup = pop(), sub = pop();
          if (typeof sub === "function" && R.isObject(sup)) {
            const proto = Object.create(R.isObject(sup.prototype) ? sup.prototype : R.OP);
            defineHidden(proto, "__constructor__", sup);
            sub.prototype = proto;
          }
          break;
        }
        case "RandomNumber": st.push(Math.floor(Math.random() * Math.max(0, R.toNumber(pop()) || 0))); break;
        case "GetTime": st.push(Date.now() - R.startTime); break;
        case "Trace": this.player.trace(R.toString(pop())); break;
        // ----- variables / members -----
        case "GetVariable": st.push(this.getVariable(ctx, pop())); break;
        case "SetVariable": { const v = pop(); this.setVariable(ctx, pop(), v); break; }
        case "DefineLocal": { const v = pop(); this.defineLocal(ctx, R.toString(pop()), v); break; }
        case "DefineLocal2": {
          const name = R.toString(pop());
          let s = ctx.scope; while (s && s.kind !== "local") s = s.parent;
          if (ctx.isFunction && s) { if (!(name in s.obj)) s.obj[name] = undefined; }
          else if (ctx.target && !R.hasProperty(ctx.target.as, name)) R.setMember(ctx.target.as, name, undefined);
          break;
        }
        case "GetMember": { const name = pop(), obj = pop(); st.push(R.getMember(obj, name)); break; }
        case "SetMember": { const v = pop(), name = pop(), obj = pop(); R.setMember(obj, name, v); break; }
        case "Delete": { const name = R.toString(pop()), obj = pop(); st.push(R.deleteMember(obj, name)); break; }
        case "Delete2": {
          const name = R.toString(pop());
          let done = false;
          for (let s = ctx.scope; s && !done; s = s.parent) if (Object.hasOwn(s.obj, name)) { done = R.deleteMember(s.obj, name); break; }
          st.push(done);
          break;
        }
        case "Enumerate": case "Enumerate2": {
          let obj = pop();
          if (a.op === "Enumerate") obj = this.getVariable(ctx, obj);
          st.push(null);
          for (const n of R.enumerate(obj)) st.push(n);
          break;
        }
        case "InitArray": {
          const n = R.toInt32(pop()); const items = [];
          for (let k = 0; k < n; k++) items.push(pop());
          st.push(R.newArray(items));
          break;
        }
        case "InitObject": {
          const n = R.toInt32(pop()); const o = R.newObject();
          for (let k = 0; k < n; k++) { const v = pop(); const name = R.toString(pop()); o[name] = v; }
          st.push(o);
          break;
        }
        case "TargetPath": { const o = pop(); const d = R.displayOf(o); st.push(d ? d.targetPath() : undefined); break; }
        // ----- calls -----
        case "CallFunction": {
          const name = pop(); const n = R.toInt32(pop()); const args = [];
          for (let k = 0; k < n; k++) args.push(pop());
          // A function found on a timeline/with object in the scope chain is called with that object as `this`.
          const { value: fn, thisObj } = typeof name === "function" ? { value: name } : this.lookupCallable(ctx, name);
          st.push(R.call(fn, thisObj, args));
          break;
        }
        case "CallMethod": {
          const name = pop(); const obj = pop(); const n = R.toInt32(pop()); const args = [];
          for (let k = 0; k < n; k++) args.push(pop());
          st.push(R.callMethod(obj, name === undefined || name === null ? "" : R.toString(name), args));
          break;
        }
        case "NewObject": {
          const name = R.toString(pop()); const n = R.toInt32(pop()); const args = [];
          for (let k = 0; k < n; k++) args.push(pop());
          const ctor = this.getVariable(ctx, name);
          if (typeof ctor !== "function" && this.player.debug) console.warn(`[AS] new ${name}: not a constructor`);
          st.push(R.construct(ctor, args));
          break;
        }
        case "NewMethod": {
          const name = pop(); const obj = pop(); const n = R.toInt32(pop()); const args = [];
          for (let k = 0; k < n; k++) args.push(pop());
          const ctor = name === undefined || name === "" ? obj : R.getMember(obj, name);
          st.push(R.construct(ctor, args));
          break;
        }
        case "Return": return { value: pop() };
        case "DefineFunction": case "DefineFunction2": {
          const f = this.makeFunction(a, ctx);
          if (a.name) this.defineLocal(ctx, a.name, f);
          else st.push(f);
          break;
        }
        case "Throw": throw new ASThrow(pop());
        case "Try": {
          const tryStart = next, catchStart = tryStart + a.trySize, finStart = catchStart + a.catchSize, end = finStart + a.finallySize;
          let res;
          try {
            res = this.exec(block, ctx, indexAt(block, tryStart), catchStart, tryStart);
          } catch (e) {
            if (!(e instanceof ASThrow) || !a.hasCatch) {
              if (a.hasFinally) { const f = this.exec(block, ctx, indexAt(block, finStart), end, finStart); if (f.value !== undefined || f.jump === undefined) { /* finally ran */ } }
              throw e;
            }
            if (a.catchInReg) ctx.regs[a.catchReg] = e.value;
            else {
              let s = ctx.scope; while (s && s.kind !== "local") s = s.parent;
              if (s) s.obj[a.catchName] = e.value; else if (ctx.target) R.setMember(ctx.target.as, a.catchName, e.value);
            }
            res = this.exec(block, ctx, indexAt(block, catchStart), finStart, catchStart);
          }
          if (a.hasFinally) {
            const f = this.exec(block, ctx, indexAt(block, finStart), end, finStart);
            if (f.jump === undefined || f.jump < finStart || f.jump > end) res = f.jump === end ? res : f;
          }
          if (res.jump === undefined) return res;                       // return inside try/catch
          if (res.jump >= tryStart && res.jump <= end) { i = indexAt(block, end); continue; }
          if (res.jump < startOff || res.jump >= endOff) return res;
          i = indexAt(block, res.jump);
          continue;
        }
        case "With": {
          const obj = pop();
          const bodyEnd = next + a.size;
          const saved = ctx.scope;
          if (R.isObject(obj)) ctx.scope = { obj, kind: "with", parent: ctx.scope };
          let res;
          try { res = this.exec(block, ctx, i + 1, bodyEnd, next); } finally { ctx.scope = saved; }
          if (res.jump === undefined) return res;
          if (res.jump < startOff || res.jump >= endOff) return res;
          i = indexAt(block, res.jump);
          continue;
        }
        // ----- control flow -----
        case "Jump": {
          const t = next + a.branch;
          if (t < startOff || t >= endOff) return { jump: t };
          i = indexAt(block, t);
          continue;
        }
        case "If": {
          if (R.toBoolean(pop())) {
            const t = next + a.branch;
            if (t < startOff || t >= endOff) return { jump: t };
            i = indexAt(block, t);
            continue;
          }
          break;
        }
        case "Call": {
          const frame = pop();
          const { clip, frame: f } = this.frameRef(ctx, frame);
          clip?.callFrame?.(f);
          break;
        }
        // ----- timeline -----
        case "Play": ctx.target?.play?.(); break;
        case "Stop": ctx.target?.stop?.(); break;
        case "NextFrame": ctx.target?.nextFrame?.(); break;
        case "PrevFrame": ctx.target?.prevFrame?.(); break;
        case "GotoFrame": ctx.target?.gotoFrame?.(a.frame + 1, true); break;
        case "GoToLabel": ctx.target?.gotoLabel?.(a.name, true); break;
        case "GotoFrame2": {
          const v = pop();
          const { clip, frame } = this.frameRef(ctx, v);
          if (clip) {
            if (typeof frame === "number") clip.gotoFrame(frame + (a.sceneBias ?? 0), !a.play);
            else clip.gotoLabel(frame, !a.play);
          }
          break;
        }
        case "WaitForFrame": case "WaitForFrame2": if (a.op === "WaitForFrame2") pop(); break; // everything is loaded
        case "StopSounds": this.player.stopAllSounds(); break;
        case "ToggleQuality": break;
        case "SetTarget": {
          const clip = a.name === "" ? ctx.baseTarget : this.resolveTarget({ ...ctx, target: ctx.baseTarget }, a.name);
          this.setTarget(ctx, clip ?? ctx.baseTarget);
          break;
        }
        case "SetTarget2": {
          const v = pop();
          const clip = v === "" || v === undefined ? ctx.baseTarget : (R.displayOf(v) ?? this.resolveTarget({ ...ctx, target: ctx.baseTarget }, v));
          this.setTarget(ctx, clip ?? ctx.baseTarget);
          break;
        }
        case "GetProperty": {
          const idx = R.toInt32(pop()); const t = pop();
          const clip = t === "" ? ctx.target : (R.displayOf(t) ?? this.resolveTarget(ctx, t));
          st.push(clip && PROP_NAMES[idx] ? clip.getProp(PROP_NAMES[idx]) : undefined);
          break;
        }
        case "SetProperty": {
          const v = pop(); const idx = R.toInt32(pop()); const t = pop();
          const clip = t === "" ? ctx.target : (R.displayOf(t) ?? this.resolveTarget(ctx, t));
          if (clip && PROP_NAMES[idx]) clip.setProp(PROP_NAMES[idx], v);
          break;
        }
        case "CloneSprite": {
          const depth = R.toInt32(pop()), name = R.toString(pop()), src = pop();
          const clip = R.displayOf(src) ?? this.resolveTarget(ctx, src);
          clip?.duplicate?.(name, depth - 16384);
          break;
        }
        case "RemoveSprite": { const t = pop(); const clip = R.displayOf(t) ?? this.resolveTarget(ctx, t); clip?.removeScripted?.(); break; }
        case "StartDrag": {
          const t = pop(); const lock = R.toBoolean(pop()); const constrain = R.toBoolean(pop());
          let rect = null;
          if (constrain) { const y2 = R.toNumber(pop()), x2 = R.toNumber(pop()), y1 = R.toNumber(pop()), x1 = R.toNumber(pop()); rect = { x1, y1, x2, y2 }; }
          const clip = R.displayOf(t) ?? this.resolveTarget(ctx, t);
          if (clip) this.player.startDrag(clip, lock, rect);
          break;
        }
        case "EndDrag": this.player.stopDrag(); break;
        case "GetURL": this.player.getURL(a.url, a.target, ctx, {}); break;
        case "GetURL2": { const target = pop(); const url = pop(); this.player.getURL(R.toString(url), target, ctx, { loadTarget: a.loadTarget, loadVariables: a.loadVariables, method: a.method }); break; }
        default:
          if (this.player.debug) console.warn("[AS] unsupported action", a.op);
      }
      i++;
    }
    return { value: undefined };
  }

  setTarget(ctx, clip) {
    if (!clip) return;
    ctx.target = clip;
    if (!ctx.isFunction) ctx.scope = this.targetScope(clip);
    else {
      // Replace the target scope in the chain.
      const rebuild = (s) => !s ? s : s.kind === "target" ? { obj: clip.as, kind: "target", parent: s.parent } : { ...s, parent: rebuild(s.parent) };
      ctx.scope = rebuild(ctx.scope);
    }
  }

  /** Parse "path:frame" / frame number / label into { clip, frame }. */
  frameRef(ctx, v) {
    const R = this.realm;
    if (typeof v === "number") return { clip: ctx.target, frame: Math.trunc(v) };
    const s = R.toString(v);
    const colon = s.lastIndexOf(":");
    let clip = ctx.target, f = s;
    if (colon >= 0) { clip = this.resolveTarget(ctx, s.slice(0, colon)); f = s.slice(colon + 1); }
    const n = Number(f);
    return { clip, frame: f !== "" && Number.isFinite(n) ? Math.trunc(n) : f };
  }
}

const NOT_SPECIAL = Symbol("notSpecial");
