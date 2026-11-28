// Built-in ActionScript 2 classes and global functions (language core and player services).
// Display classes (MovieClip, Button, TextField) live in display.mjs.
import { DO, PRIM, CLASSNAME, defineHidden, numberToString } from "./avm1.mjs";

export function installGlobals(R, player) {
  const G = R.global;
  const nf = (fn, proto) => R.native(fn, proto);
  const hide = (o, k, v) => defineHidden(o, k, v);
  const def = (name, v) => hide(G, name, v);

  // ---------------- Object ----------------
  const OP = R.OP;
  const ObjectCtor = nf(function (v) { return R.isObject(v) ? v : R.newObject(); }, OP);
  ObjectCtor.construct = (args) => (R.isObject(args[0]) ? args[0] : R.newObject());
  R.methods(OP, {
    toString() { return R.isObject(this) && typeof this === "function" ? "[type Function]" : "[object Object]"; },
    toLocaleString() { return "[object Object]"; },
    valueOf() { return this; },
    hasOwnProperty(n) { return R.isObject(this) && Object.hasOwn(this, R.toString(n)); },
    isPropertyEnumerable(n) { const d = R.isObject(this) && Object.getOwnPropertyDescriptor(this, R.toString(n)); return !!d && d.enumerable; },
    isPrototypeOf(o) { for (let p = R.isObject(o) ? Object.getPrototypeOf(o) : null; p; p = Object.getPrototypeOf(p)) if (p === this) return true; return false; },
    addProperty(name, getter, setter) {
      if (!R.isObject(this) || typeof getter !== "function") return false;
      const self = R;
      Object.defineProperty(this, R.toString(name), {
        get() { return self.call(getter, this, []); },
        set(v) { if (typeof setter === "function") self.call(setter, this, [v]); },
        enumerable: true, configurable: true,
      });
      return true;
    },
    watch() { return false; },
    unwatch() { return false; },
  });
  hide(ObjectCtor, "registerClass", nf((name, ctor) => { player.registerClass(R.toString(name), ctor); return true; }));
  def("Object", ObjectCtor);

  // ---------------- Function ----------------
  const FunctionCtor = nf(function () { return undefined; }, R.FP);
  R.methods(R.FP, {
    call(thisArg, ...args) { return R.call(this, thisArg, args); },
    apply(thisArg, argArray) { return R.call(this, thisArg, Array.isArray(argArray) ? [...argArray] : []); },
    toString() { return "[type Function]"; },
  });
  def("Function", FunctionCtor);

  // ---------------- Array ----------------
  const AP = Object.create(OP);
  R.AP = AP;
  // JS iteration over AS arrays (spread, for-of); symbols are invisible to ActionScript.
  defineHidden(AP, Symbol.iterator, Array.prototype[Symbol.iterator]);
  const ArrayCtor = nf(function (...args) { return makeArray(args); }, AP);
  function makeArray(args) {
    if (args.length === 1 && typeof args[0] === "number") { const a = R.newArray([]); a.length = Math.max(0, args[0] | 0); return a; }
    return R.newArray(args);
  }
  ArrayCtor.construct = makeArray;
  const cmpDefault = (opts) => (x, y) => {
    let r;
    if (opts & 16) r = R.toNumber(x) - R.toNumber(y);
    else {
      let a = R.toString(x), b = R.toString(y);
      if (opts & 1) { a = a.toLowerCase(); b = b.toLowerCase(); }
      r = a < b ? -1 : a > b ? 1 : 0;
    }
    return opts & 2 ? -r : r;
  };
  function sortImpl(arr, cmp, opts) {
    const idx = Array.from({ length: arr.length }, (_, i) => i);
    idx.sort((i, j) => cmp(arr[i], arr[j]));
    if (opts & 4) for (let k = 1; k < idx.length; k++) if (cmp(arr[idx[k - 1]], arr[idx[k]]) === 0) return 0;
    if (opts & 8) return R.newArray(idx);
    const sorted = idx.map((i) => arr[i]);
    sorted.forEach((v, i) => { arr[i] = v; });
    return arr;
  }
  R.methods(AP, {
    push(...v) { return Array.prototype.push.apply(this, v); },
    pop() { return Array.prototype.pop.call(this); },
    shift() { return Array.prototype.shift.call(this); },
    unshift(...v) { return Array.prototype.unshift.apply(this, v); },
    slice(s, e) { return R.newArray(Array.prototype.slice.call(this, s === undefined ? 0 : R.toInt32(s), e === undefined ? undefined : R.toInt32(e))); },
    splice(s, n, ...items) { return R.newArray(n === undefined ? Array.prototype.splice.call(this, R.toInt32(s)) : Array.prototype.splice.call(this, R.toInt32(s), R.toInt32(n), ...items)); },
    concat(...v) { const out = Array.from(this); for (const x of v) { if (Array.isArray(x)) out.push(...x); else out.push(x); } return R.newArray(out); },
    join(sep) { return Array.from(this, (x) => R.toString(x)).join(sep === undefined ? "," : R.toString(sep)); },
    toString() { return Array.from(this, (x) => R.toString(x)).join(","); },
    reverse() { return Array.prototype.reverse.call(this); },
    sort(a, b) {
      let cmp, opts = 0;
      if (typeof a === "function") { cmp = (x, y) => R.toNumber(R.call(a, undefined, [x, y])) || 0; opts = R.toInt32(b); if (opts & 2) { const c = cmp; cmp = (x, y) => -c(x, y); } }
      else { opts = R.toInt32(a); cmp = cmpDefault(opts); }
      return sortImpl(this, cmp, opts);
    },
    sortOn(names, opts) {
      const fields = Array.isArray(names) ? [...names] : [names];
      const optList = Array.isArray(opts) ? [...opts] : fields.map(() => R.toInt32(opts));
      const cmp = (x, y) => {
        for (let k = 0; k < fields.length; k++) {
          const r = cmpDefault(optList[k] ?? 0)(R.getMember(x, fields[k]), R.getMember(y, fields[k]));
          if (r) return r;
        }
        return 0;
      };
      return sortImpl(this, cmp, optList[0] ?? 0);
    },
  });
  Object.assign(ArrayCtor, { CASEINSENSITIVE: 1, DESCENDING: 2, UNIQUESORT: 4, RETURNINDEXEDARRAY: 8, NUMERIC: 16 });
  def("Array", ArrayCtor);

  // ---------------- String / Number / Boolean ----------------
  const SP = Object.create(OP), NP = Object.create(OP), BP = Object.create(OP);
  R.SP = SP; R.NP = NP; R.BP = BP;
  const str = (t) => R.toString(t !== null && typeof t === "object" && PRIM in t ? t[PRIM] : t);
  const wrapper = (proto, conv) => (args) => { const o = Object.create(proto); defineHidden(o, PRIM, conv(args[0])); return o; };
  const StringCtor = nf(function (v) { return arguments.length ? R.toString(v) : ""; }, SP);
  StringCtor.construct = wrapper(SP, (v) => (v === undefined ? "" : R.toString(v)));
  R.methods(SP, {
    toString() { return str(this); }, valueOf() { return str(this); },
    charAt(i) { return str(this).charAt(R.toInt32(i)); },
    charCodeAt(i) { const c = str(this).charCodeAt(R.toInt32(i)); return c; },
    concat(...v) { return str(this) + v.map((x) => R.toString(x)).join(""); },
    indexOf(s, from) { return str(this).indexOf(R.toString(s), from === undefined ? 0 : R.toInt32(from)); },
    lastIndexOf(s, from) { return from === undefined ? str(this).lastIndexOf(R.toString(s)) : str(this).lastIndexOf(R.toString(s), R.toInt32(from)); },
    slice(a, b) { return str(this).slice(R.toInt32(a), b === undefined ? undefined : R.toInt32(b)); },
    substr(a, n) { const s = str(this); let st = R.toInt32(a); if (st < 0) st = Math.max(0, s.length + st); return n === undefined ? s.substr(st) : s.substr(st, R.toInt32(n)); },
    substring(a, b) { const s = str(this); let x = R.toInt32(a), y = b === undefined ? s.length : R.toInt32(b); return s.substring(Math.max(0, x), Math.max(0, y)); },
    split(sep, limit) {
      const s = str(this);
      let parts = sep === undefined ? [s] : s.split(R.toString(sep));
      if (limit !== undefined) parts = parts.slice(0, R.toInt32(limit));
      return R.newArray(parts);
    },
    toLowerCase() { return str(this).toLowerCase(); },
    toUpperCase() { return str(this).toUpperCase(); },
  });
  hide(StringCtor, "fromCharCode", nf((...c) => String.fromCharCode(...c.map((x) => R.toInt32(x)))));
  def("String", StringCtor);

  const num = (t) => (t !== null && typeof t === "object" && PRIM in t ? t[PRIM] : R.toNumber(t));
  const NumberCtor = nf(function (v) { return arguments.length ? R.toNumber(v) : 0; }, NP);
  NumberCtor.construct = wrapper(NP, (v) => (v === undefined ? 0 : R.toNumber(v)));
  R.methods(NP, {
    toString(radix) { const n = num(this); return radix === undefined || R.toInt32(radix) === 10 ? numberToString(n) : n.toString(R.toInt32(radix)); },
    valueOf() { return num(this); },
  });
  Object.assign(NumberCtor, { MAX_VALUE: Number.MAX_VALUE, MIN_VALUE: Number.MIN_VALUE, NaN: NaN, NEGATIVE_INFINITY: -Infinity, POSITIVE_INFINITY: Infinity });
  def("Number", NumberCtor);

  const BooleanCtor = nf(function (v) { return R.toBoolean(v); }, BP);
  BooleanCtor.construct = wrapper(BP, (v) => R.toBoolean(v));
  R.methods(BP, {
    toString() { return R.toString(typeof this === "object" ? this[PRIM] : this); },
    valueOf() { return typeof this === "object" ? this[PRIM] : this; },
  });
  def("Boolean", BooleanCtor);

  // ---------------- Math ----------------
  const MathObj = R.newObject();
  for (const k of ["abs", "acos", "asin", "atan", "atan2", "ceil", "cos", "exp", "floor", "log", "max", "min", "pow", "round", "sin", "sqrt", "tan"]) {
    hide(MathObj, k, nf((...a) => Math[k](...a.map((x) => R.toNumber(x)))));
  }
  hide(MathObj, "round", nf((x) => Math.floor(R.toNumber(x) + 0.5)));
  hide(MathObj, "random", nf(() => Math.random()));
  Object.assign(MathObj, { E: Math.E, LN10: Math.LN10, LN2: Math.LN2, LOG10E: Math.LOG10E, LOG2E: Math.LOG2E, PI: Math.PI, SQRT1_2: Math.SQRT1_2, SQRT2: Math.SQRT2 });
  for (const k of Object.keys(MathObj)) Object.defineProperty(MathObj, k, { enumerable: false });
  def("Math", MathObj);

  // ---------------- Date ----------------
  const DP = Object.create(OP);
  const DateCtor = nf(function () { return dateString(new Date()); }, DP);
  const dateOf = (t) => (t && t[PRIM] instanceof Date ? t[PRIM] : new Date(NaN));
  const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"], MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  function dateString(d) {
    if (Number.isNaN(d.getTime())) return "Invalid Date";
    const off = -d.getTimezoneOffset(), sign = off >= 0 ? "+" : "-", oh = String(Math.floor(Math.abs(off) / 60)).padStart(2, "0"), om = String(Math.abs(off) % 60).padStart(2, "0");
    const p = (n) => String(n).padStart(2, "0");
    return `${DAYS[d.getDay()]} ${MONTHS[d.getMonth()]} ${d.getDate()} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())} GMT${sign}${oh}${om} ${d.getFullYear()}`;
  }
  DateCtor.construct = (args) => {
    const o = Object.create(DP);
    let d;
    if (!args.length) d = new Date();
    else if (args.length === 1) d = new Date(R.toNumber(args[0]));
    else { const n = args.map((x) => R.toNumber(x)); d = new Date(n[0], n[1], n[2] ?? 1, n[3] ?? 0, n[4] ?? 0, n[5] ?? 0, n[6] ?? 0); if (n[0] >= 0 && n[0] < 100) d.setFullYear(1900 + n[0]); }
    defineHidden(o, PRIM, d);
    defineHidden(o, CLASSNAME, "Date");
    return o;
  };
  const dateMethods = {};
  for (const m of ["getDate", "getDay", "getFullYear", "getHours", "getMilliseconds", "getMinutes", "getMonth", "getSeconds", "getTime", "getTimezoneOffset",
    "getUTCDate", "getUTCDay", "getUTCFullYear", "getUTCHours", "getUTCMilliseconds", "getUTCMinutes", "getUTCMonth", "getUTCSeconds"]) {
    dateMethods[m] = function () { return dateOf(this)[m](); };
  }
  dateMethods.getYear = function () { return dateOf(this).getFullYear() - 1900; };
  for (const m of ["setDate", "setFullYear", "setHours", "setMilliseconds", "setMinutes", "setMonth", "setSeconds", "setTime",
    "setUTCDate", "setUTCFullYear", "setUTCHours", "setUTCMilliseconds", "setUTCMinutes", "setUTCMonth", "setUTCSeconds"]) {
    dateMethods[m] = function (...a) { return dateOf(this)[m](...a.map((x) => R.toNumber(x))); };
  }
  dateMethods.setYear = function (y) { return dateOf(this).setFullYear(R.toNumber(y) < 100 ? 1900 + R.toNumber(y) : R.toNumber(y)); };
  dateMethods.toString = function () { return dateString(dateOf(this)); };
  dateMethods.valueOf = function () { return dateOf(this).getTime(); };
  R.methods(DP, dateMethods);
  hide(DateCtor, "UTC", nf((...a) => Date.UTC(...a.map((x) => R.toNumber(x)))));
  def("Date", DateCtor);

  // ---------------- global functions ----------------
  def("parseInt", nf((s, radix) => { const r = radix === undefined ? undefined : R.toInt32(radix); const t = R.toString(s).trim(); if (r === undefined && /^0[0-7]+$/.test(t)) return parseInt(t, 8); return parseInt(t, r); }));
  def("parseFloat", nf((s) => parseFloat(R.toString(s))));
  def("isNaN", nf((v) => Number.isNaN(R.toNumber(v))));
  def("isFinite", nf((v) => Number.isFinite(R.toNumber(v))));
  def("escape", nf((s) => escape(R.toString(s)).replace(/%u([0-9A-F]{4})/g, (m, h) => encodeURIComponent(String.fromCharCode(parseInt(h, 16))).toUpperCase())));
  def("unescape", nf((s) => { const t = R.toString(s); try { return decodeURIComponent(t.replace(/\+/g, "%2B")); } catch { return unescape(t); } }));
  def("getTimer", nf(() => Date.now() - R.startTime));
  def("getVersion", nf(() => "WIN 9,0,0,0"));
  def("trace", nf((v) => player.trace(R.toString(v))));
  def("updateAfterEvent", nf(() => player.requestRender()));
  def("ASnative", nf(() => nf(() => undefined)));
  def("MMExecute", nf(() => ""));
  def("ASSetPropFlags", nf((obj, props, set, clear) => {
    if (!R.isObject(obj)) return;
    const names = props === null || props === undefined ? Object.getOwnPropertyNames(obj) : Array.isArray(props) ? [...props].map((p) => R.toString(p)) : R.toString(props).split(",");
    const s = R.toInt32(set), c = R.toInt32(clear);
    for (const n of names) {
      const d = Object.getOwnPropertyDescriptor(obj, n);
      if (!d || !d.configurable) continue;
      let enumerable = d.enumerable;
      if (s & 1) enumerable = false;
      if (c & 1) enumerable = true;
      Object.defineProperty(obj, n, { enumerable });
    }
  }));

  // Timers
  const timers = new Map();
  let timerId = 0;
  function addTimer(repeat, args) {
    let fn, thisObj, ms, rest;
    if (typeof args[0] === "function") { fn = args[0]; ms = args[1]; rest = args.slice(2); }
    else { thisObj = args[0]; const name = R.toString(args[1]); fn = { name }; ms = args[2]; rest = args.slice(3); }
    const id = ++timerId;
    const run = () => {
      if (repeat === false) timers.delete(id);
      if (fn.name !== undefined && thisObj) R.callMethod(thisObj, fn.name, rest);
      else R.call(fn, undefined, rest);
      player.afterScript();
    };
    const delay = Math.max(R.toNumber(ms) || 0, 10);
    const h = repeat ? setInterval(() => player.safely(run), delay) : setTimeout(() => player.safely(run), delay);
    timers.set(id, { h, repeat });
    return id;
  }
  function clearTimer(id) { const t = timers.get(R.toInt32(id)); if (t) { (t.repeat ? clearInterval : clearTimeout)(t.h); timers.delete(R.toInt32(id)); } }
  def("setInterval", nf((...a) => addTimer(true, a)));
  def("clearInterval", nf(clearTimer));
  def("setTimeout", nf((...a) => addTimer(false, a)));
  def("clearTimeout", nf(clearTimer));
  player.clearTimers = () => { for (const id of [...timers.keys()]) clearTimer(id); };

  // ---------------- AsBroadcaster ----------------
  const broadcast = function (name, ...args) {
    const list = R.getMember(this, "_listeners");
    if (!Array.isArray(list)) return false;
    for (const l of [...list]) R.callMethod(l, R.toString(name), args);
    return list.length > 0;
  };
  const addListener = function (l) { let list = R.getMember(this, "_listeners"); if (!Array.isArray(list)) { list = R.newArray(); hide(this, "_listeners", list); } if (!Array.prototype.includes.call(list, l)) Array.prototype.push.call(list, l); return true; };
  const removeListener = function (l) { const list = R.getMember(this, "_listeners"); if (!Array.isArray(list)) return false; const i = Array.prototype.indexOf.call(list, l); if (i < 0) return false; Array.prototype.splice.call(list, i, 1); return true; };
  const AsBroadcaster = R.newObject();
  const fnBroadcast = nf(broadcast), fnAdd = nf(addListener), fnRemove = nf(removeListener);
  R.methods(AsBroadcaster, {
    initialize(obj) {
      if (!R.isObject(obj)) return;
      hide(obj, "_listeners", R.newArray());
      hide(obj, "broadcastMessage", fnBroadcast);
      hide(obj, "addListener", fnAdd);
      hide(obj, "removeListener", fnRemove);
    },
  });
  hide(AsBroadcaster, "broadcastMessage", fnBroadcast);
  hide(AsBroadcaster, "addListener", fnAdd);
  hide(AsBroadcaster, "removeListener", fnRemove);
  def("AsBroadcaster", AsBroadcaster);
  const broadcaster = () => { const o = R.newObject(); R.callMethod(AsBroadcaster, "initialize", [o]); return o; };
  R.broadcastTo = (obj, name, args = []) => { if (R.isObject(obj)) R.callMethod(obj, "broadcastMessage", [name, ...args]); };

  // ---------------- Key / Mouse / Stage / Selection / System ----------------
  const Key = broadcaster();
  Object.assign(Key, { BACKSPACE: 8, CAPSLOCK: 20, CONTROL: 17, DELETEKEY: 46, DOWN: 40, END: 35, ENTER: 13, ESCAPE: 27, HOME: 36, INSERT: 45, LEFT: 37, PGDN: 34, PGUP: 33, RIGHT: 39, SHIFT: 16, SPACE: 32, TAB: 9, UP: 38, ALT: 18 });
  R.methods(Key, {
    isDown(code) { return player.keys.down.has(R.toInt32(code)); },
    isToggled() { return false; },
    getCode() { return player.keys.lastCode; },
    getAscii() { return player.keys.lastAscii; },
  });
  def("Key", Key);
  const Mouse = broadcaster();
  R.methods(Mouse, { hide() { player.setCursorHidden(true); return 1; }, show() { player.setCursorHidden(false); return 0; } });
  def("Mouse", Mouse);
  const Stage = broadcaster();
  Object.defineProperty(Stage, "width", { get: () => player.stageWidth, enumerable: false, configurable: true });
  Object.defineProperty(Stage, "height", { get: () => player.stageHeight, enumerable: false, configurable: true });
  Object.assign(Stage, { scaleMode: "showAll", align: "", showMenu: true });
  def("Stage", Stage);
  const Selection = broadcaster();
  R.methods(Selection, {
    getFocus() { return player.focus ? player.focus.targetPath() : null; },
    setFocus(t) { player.focus = R.displayOf(t) ?? null; return true; },
    getBeginIndex() { return -1; }, getEndIndex() { return -1; }, getCaretIndex() { return -1; }, setSelection() {},
  });
  def("Selection", Selection);
  const lang = (globalThis.navigator?.language || "en").slice(0, 2);
  const System = R.newObject();
  const caps = R.newObject();
  Object.assign(caps, { language: lang, os: "Windows XP", version: "WIN 9,0,0,0", playerType: "PlugIn", manufacturer: "Adobe Windows", screenResolutionX: globalThis.screen?.width ?? 1024, screenResolutionY: globalThis.screen?.height ?? 768, hasAudio: true, hasMP3: true, isDebugger: false, serverString: "" });
  System.capabilities = caps;
  const security = R.newObject();
  R.methods(security, { allowDomain() {}, allowInsecureDomain() {}, loadPolicyFile() {} });
  System.security = security;
  R.methods(System, { setClipboard(s) { globalThis.navigator?.clipboard?.writeText(R.toString(s)).catch(() => {}); }, showSettings() {} });
  System.useCodepage = false;
  def("System", System);

  // ---------------- SharedObject (localStorage) ----------------
  const SOP = Object.create(OP);
  const SharedObject = nf(function () {}, SOP);
  const toPlain = (v, seen = new Set()) => {
    if (!R.isObject(v) || typeof v === "function" || v[DO]) return typeof v === "function" || (R.isObject(v) && v[DO]) ? undefined : v;
    if (seen.has(v)) return undefined;
    seen.add(v);
    if (Array.isArray(v)) return { $a: Array.from(v, (x) => toPlain(x, seen)) };
    if (v[CLASSNAME] === "Date") return { $d: v[PRIM].getTime() };
    const o = {};
    for (const k in v) o[k] = toPlain(v[k], seen);
    return o;
  };
  const fromPlain = (v) => {
    if (v === null || typeof v !== "object") return v;
    if (Array.isArray(v.$a)) return R.newArray(v.$a.map(fromPlain));
    if ("$d" in v) return DateCtor.construct([v.$d]);
    const o = R.newObject();
    for (const k of Object.keys(v)) o[k] = fromPlain(v[k]);
    return o;
  };
  const soCache = new Map();
  R.methods(SOP, {
    flush() { try { localStorage.setItem(this[PRIM], JSON.stringify(toPlain(this.data))); } catch { return false; } return true; },
    clear() { try { localStorage.removeItem(this[PRIM]); } catch {} this.data = R.newObject(); },
    getSize() { try { return (localStorage.getItem(this[PRIM]) ?? "").length; } catch { return 0; } },
    close() {}, connect() { return false; }, setFps() { return false; },
  });
  hide(SharedObject, "getLocal", nf((name, path) => {
    const key = `swf2html5:so:${path === undefined ? player.movieKey() : R.toString(path)}:${R.toString(name)}`;
    if (soCache.has(key)) return soCache.get(key);
    const so = Object.create(SOP);
    defineHidden(so, PRIM, key);
    let data = null;
    try { const s = localStorage.getItem(key); data = s ? fromPlain(JSON.parse(s)) : null; } catch {}
    so.data = R.isObject(data) ? data : R.newObject();
    soCache.set(key, so);
    return so;
  }));
  hide(SharedObject, "getRemote", nf(() => null));
  globalThis.addEventListener?.("pagehide", () => { for (const so of soCache.values()) R.callMethod(so, "flush", []); });
  def("SharedObject", SharedObject);

  // ---------------- TextFormat ----------------
  const TFP = Object.create(OP);
  const TF_FIELDS = ["font", "size", "color", "bold", "italic", "underline", "url", "target", "align", "leftMargin", "rightMargin", "indent", "leading"];
  const TextFormat = nf(function (...args) {
    for (const k of [...TF_FIELDS, "blockIndent", "bullet", "tabStops", "letterSpacing", "kerning", "display"]) this[k] = null;
    TF_FIELDS.forEach((k, i) => { if (args[i] !== undefined) this[k] = args[i]; });
  }, TFP);
  R.methods(TFP, {
    getTextExtent(text) {
      const o = R.newObject();
      const m = player.measureText(this, R.toString(text));
      o.width = o.textFieldWidth = m.width; o.height = o.textFieldHeight = m.height; o.ascent = m.ascent; o.descent = m.descent;
      return o;
    },
  });
  def("TextFormat", TextFormat);

  // ---------------- Color ----------------
  const CP = Object.create(OP);
  const Color = nf(function (target) { defineHidden(this, PRIM, target); }, CP);
  const colorTarget = (c) => { const t = c[PRIM]; return R.displayOf(t) ?? (typeof t === "string" ? player.avm.resolveTarget({ target: player.root(), scope: player.avm.globalScope }, t) : null); };
  R.methods(CP, {
    setRGB(rgb) { const d = colorTarget(this); if (!d) return; const v = R.toInt32(rgb); d.setColorTransform({ rm: 0, gm: 0, bm: 0, am: d.cxform?.am ?? 1, ra: (v >> 16) & 255, ga: (v >> 8) & 255, ba: v & 255, aa: d.cxform?.aa ?? 0 }); },
    getRGB() { const c = colorTarget(this)?.cxform; return c ? ((c.ra & 255) << 16) | ((c.ga & 255) << 8) | (c.ba & 255) : 0; },
    setTransform(t) {
      const d = colorTarget(this); if (!d || !R.isObject(t)) return;
      const g = (k, def) => { const v = R.getMember(t, k); return v === undefined ? def : R.toNumber(v); };
      const c = d.cxform ?? { rm: 1, gm: 1, bm: 1, am: 1, ra: 0, ga: 0, ba: 0, aa: 0 };
      d.setColorTransform({ rm: g("ra", c.rm * 100) / 100, gm: g("ga", c.gm * 100) / 100, bm: g("ba", c.bm * 100) / 100, am: g("aa", c.am * 100) / 100, ra: g("rb", c.ra), ga: g("gb", c.ga), ba: g("bb", c.ba), aa: g("ab", c.aa) });
    },
    getTransform() {
      const c = colorTarget(this)?.cxform ?? { rm: 1, gm: 1, bm: 1, am: 1, ra: 0, ga: 0, ba: 0, aa: 0 };
      const o = R.newObject();
      Object.assign(o, { ra: c.rm * 100, ga: c.gm * 100, ba: c.bm * 100, aa: c.am * 100, rb: c.ra, gb: c.ga, bb: c.ba, ab: c.aa });
      return o;
    },
  });
  def("Color", Color);

  // ---------------- Sound ----------------
  const SNP = Object.create(OP);
  const Sound = nf(function (target) { defineHidden(this, PRIM, { target: R.displayOf(target) ?? null, volume: 100, pan: 0, sound: null }); }, SNP);
  R.methods(SNP, {
    attachSound(id) { const s = this[PRIM]; s.sound = player.sounds.fromLinkage(R.toString(id), s.target); },
    loadSound(url, streaming) { const s = this[PRIM]; s.sound = player.sounds.fromUrl(R.toString(url), s.target); s.sound.onLoad = (ok) => { R.callMethod(this, "onLoad", [ok]); player.afterScript(); }; s.sound.onComplete = () => { R.callMethod(this, "onSoundComplete", []); player.afterScript(); }; s.sound.volume = s.volume; if (R.toBoolean(streaming)) s.sound.play(0, 0); },
    start(offset, loops) { const s = this[PRIM]; if (!s.sound) return; s.sound.volume = s.volume; s.sound.onComplete = () => { R.callMethod(this, "onSoundComplete", []); player.afterScript(); }; s.sound.play(R.toNumber(offset) || 0, R.toInt32(loops)); },
    stop(id) { const s = this[PRIM]; if (id !== undefined) player.sounds.stopLinkage(R.toString(id)); else if (s.sound) s.sound.stop(); else player.stopAllSounds(); },
    setVolume(v) { const s = this[PRIM]; s.volume = R.toNumber(v); if (s.sound) s.sound.volume = s.volume; else player.sounds.setTargetVolume(s.target, s.volume); },
    getVolume() { return this[PRIM].volume; },
    setPan(p) { this[PRIM].pan = R.toNumber(p); }, getPan() { return this[PRIM].pan; },
    setTransform() {}, getTransform() { return R.newObject(); },
    getBytesLoaded() { return this[PRIM].sound?.loaded ? 1 : 0; }, getBytesTotal() { return 1; },
  });
  Object.defineProperty(SNP, "duration", { get() { return Math.round((this[PRIM]?.sound?.duration ?? 0) * 1000); }, enumerable: false, configurable: true });
  Object.defineProperty(SNP, "position", { get() { return Math.round((this[PRIM]?.sound?.position ?? 0) * 1000); }, enumerable: false, configurable: true });
  def("Sound", Sound);

  // ---------------- XML / XMLNode / LoadVars ----------------
  installXml(R, player, nf, hide, def);

  // ---------------- misc stubs ----------------
  const CMP = Object.create(OP);
  const ContextMenu = nf(function () { this.customItems = R.newArray(); this.builtInItems = R.newObject(); }, CMP);
  R.methods(CMP, { hideBuiltInItems() {}, copy() { return R.construct(ContextMenu, []); } });
  def("ContextMenu", ContextMenu);
  def("ContextMenuItem", nf(function (caption, onSelect) { this.caption = caption; this.onSelect = onSelect; this.enabled = true; this.visible = true; }));
  const Accessibility = R.newObject();
  R.methods(Accessibility, { isActive() { return false; }, updateProperties() {} });
  def("Accessibility", Accessibility);
  def("Video", nf(function () {}));
  def("NetConnection", nf(function () { R.methods(this, { connect() { return true; } }); }));
  def("NetStream", nf(function () { R.methods(this, { play() {}, pause() {}, close() {}, seek() {}, setBufferTime() {} }); }));
  def("Camera", R.newObject());
  def("Microphone", R.newObject());
  def("PrintJob", nf(function () { R.methods(this, { start() { return false; }, addPage() { return false; }, send() {} }); }));
  def("Error", nf(function (msg) { if (msg !== undefined) this.message = msg; }));
  R.methods(G.Error.prototype, { toString() { return R.toString(R.getMember(this, "message")); } });
  G.Error.prototype.message = "Error";
  G.Error.prototype.name = "Error";
}

const XML_ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
const decodeXmlEntities = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e) => {
  if (e[0] === "#") return String.fromCodePoint(e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
  return XML_ENTITIES[e.toLowerCase()] ?? m;
});

/**
 * Tolerant XML parser modelled on Flash Player's: accepts attributes without separating
 * whitespace, unquoted values and mismatched close tags. Returns a plain tree:
 * { children: [{ type: "element", name, attrs: [[k, v]], children } | { type: "text", value }], status, xmlDecl, docTypeDecl }.
 * status follows XML.status: 0 ok, -9 unterminated/unbalanced elements, -10 malformed.
 */
export function parseXmlLenient(src) {
  const root = { type: "element", name: null, attrs: [], children: [] };
  const stack = [root];
  let status = 0, xmlDecl, docTypeDecl;
  let i = 0;
  const top = () => stack[stack.length - 1];
  while (i < src.length) {
    const lt = src.indexOf("<", i);
    if (lt < 0) { top().children.push({ type: "text", value: decodeXmlEntities(src.slice(i)) }); break; }
    if (lt > i) top().children.push({ type: "text", value: decodeXmlEntities(src.slice(i, lt)) });
    if (src.startsWith("<!--", lt)) { const e = src.indexOf("-->", lt + 4); i = e < 0 ? src.length : e + 3; continue; }
    if (src.startsWith("<![CDATA[", lt)) { const e = src.indexOf("]]>", lt + 9); top().children.push({ type: "text", value: src.slice(lt + 9, e < 0 ? src.length : e) }); i = e < 0 ? src.length : e + 3; continue; }
    if (src.startsWith("<?", lt)) { const e = src.indexOf("?>", lt + 2); const decl = src.slice(lt, e < 0 ? src.length : e + 2); if (/^<\?xml\b/i.test(decl)) xmlDecl = decl; i = e < 0 ? src.length : e + 2; continue; }
    if (src.startsWith("<!", lt)) { const e = src.indexOf(">", lt + 2); docTypeDecl = src.slice(lt, e < 0 ? src.length : e + 1); i = e < 0 ? src.length : e + 1; continue; }
    if (src[lt + 1] === "/") {
      const e = src.indexOf(">", lt + 2);
      const name = src.slice(lt + 2, e < 0 ? src.length : e).trim();
      // Close the nearest matching open element (case-insensitive); ignore stray close tags.
      for (let k = stack.length - 1; k > 0; k--) {
        if (stack[k].name.toLowerCase() === name.toLowerCase()) { if (k !== stack.length - 1) status = -9; stack.length = k; break; }
      }
      i = e < 0 ? src.length : e + 1;
      continue;
    }
    // Start tag: name, attributes, optional "/".
    let j = lt + 1;
    const nameMatch = /^[^\s/>]+/.exec(src.slice(j, j + 256));
    if (!nameMatch) { top().children.push({ type: "text", value: "<" }); i = lt + 1; status = -10; continue; }
    const el = { type: "element", name: nameMatch[0], attrs: [], children: [] };
    j += nameMatch[0].length;
    let selfClose = false;
    while (j < src.length) {
      while (j < src.length && /\s/.test(src[j])) j++;
      if (src[j] === ">") { j++; break; }
      if (src[j] === "/" ) { selfClose = true; j++; continue; }
      const an = /^[^\s=/>]+/.exec(src.slice(j, j + 256));
      if (!an) { j++; continue; }
      j += an[0].length;
      while (j < src.length && /\s/.test(src[j])) j++;
      let value = "";
      if (src[j] === "=") {
        j++;
        while (j < src.length && /\s/.test(src[j])) j++;
        const q = src[j];
        if (q === '"' || q === "'") { const e = src.indexOf(q, j + 1); value = src.slice(j + 1, e < 0 ? src.length : e); j = e < 0 ? src.length : e + 1; }
        else { const m = /^[^\s>]+/.exec(src.slice(j)); value = m ? m[0] : ""; j += value.length; }
      }
      el.attrs.push([an[0], decodeXmlEntities(value)]);
    }
    top().children.push(el);
    if (!selfClose) stack.push(el);
    i = j;
  }
  if (stack.length > 1) status = -9;
  return { children: root.children, status, xmlDecl, docTypeDecl };
}

function installXml(R, player, nf, hide, def) {
  const OP = R.OP;
  const XNP = Object.create(OP);
  const relink = (node) => {
    const kids = node.childNodes;
    for (let i = 0; i < kids.length; i++) {
      const k = kids[i];
      k.parentNode = node;
      k.previousSibling = kids[i - 1] ?? null;
      k.nextSibling = kids[i + 1] ?? null;
    }
    node.firstChild = kids[0] ?? null;
    node.lastChild = kids[kids.length - 1] ?? null;
  };
  const makeNode = (proto, type, value) => initNode(Object.create(proto), type, value);
  const initNode = (n, type, value) => {
    n.nodeType = type;
    n.nodeName = type === 1 ? value : null;
    n.nodeValue = type === 3 ? value : null;
    n.attributes = R.newObject();
    n.childNodes = R.newArray();
    n.parentNode = null; n.firstChild = null; n.lastChild = null; n.nextSibling = null; n.previousSibling = null;
    for (const k of ["parentNode", "firstChild", "lastChild", "nextSibling", "previousSibling", "childNodes"]) Object.defineProperty(n, k, { enumerable: false });
    return n;
  };
  const XMLNode = nf(function (type, value) { initNode(this, R.toInt32(type), value === undefined ? null : R.toString(value)); }, XNP);
  const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
  const serialize = (n) => {
    if (n.nodeType === 3) return esc(R.toString(n.nodeValue ?? ""));
    const inner = Array.from(n.childNodes, serialize).join("");
    if (!n.nodeName) return inner;
    const attrs = Object.keys(n.attributes).map((k) => ` ${k}="${esc(R.toString(n.attributes[k]))}"`).join("");
    return inner ? `<${n.nodeName}${attrs}>${inner}</${n.nodeName}>` : `<${n.nodeName}${attrs} />`;
  };
  R.methods(XNP, {
    appendChild(c) { if (!R.isObject(c)) return; if (c.parentNode) R.callMethod(c, "removeNode", []); Array.prototype.push.call(this.childNodes, c); relink(this); },
    insertBefore(c, before) { const i = Array.prototype.indexOf.call(this.childNodes, before); if (i < 0) return; if (c.parentNode) R.callMethod(c, "removeNode", []); Array.prototype.splice.call(this.childNodes, i, 0, c); relink(this); },
    removeNode() { const p = this.parentNode; if (!p) return; const i = Array.prototype.indexOf.call(p.childNodes, this); if (i >= 0) Array.prototype.splice.call(p.childNodes, i, 1); relink(p); this.parentNode = this.nextSibling = this.previousSibling = null; },
    cloneNode(deep) { const c = makeNode(Object.getPrototypeOf(this), this.nodeType, this.nodeType === 1 ? this.nodeName : this.nodeValue); for (const k of Object.keys(this.attributes)) c.attributes[k] = this.attributes[k]; if (R.toBoolean(deep)) { for (const k of this.childNodes) Array.prototype.push.call(c.childNodes, R.callMethod(k, "cloneNode", [true])); relink(c); } return c; },
    hasChildNodes() { return this.childNodes.length > 0; },
    toString() { return serialize(this); },
    getNamespaceForPrefix() { return null; }, getPrefixForNamespace() { return null; },
  });

  const XP = Object.create(XNP);
  const parseInto = (xml, text) => {
    xml.childNodes.length = 0;
    const ignoreWhite = R.toBoolean(xml.ignoreWhite);
    const src = R.toString(text);
    const tree = parseXmlLenient(src);
    xml.status = tree.status;
    const conv = (t, parent) => {
      for (const c of t.children) {
        let n;
        if (c.type === "text") {
          if (ignoreWhite && !c.value.trim()) continue;
          n = makeNode(XNP, 3, c.value);
        } else {
          n = makeNode(XNP, 1, c.name);
          for (const [k, v] of c.attrs) n.attributes[k] = v;
          conv(c, n);
        }
        Array.prototype.push.call(parent.childNodes, n);
      }
      relink(parent);
    };
    conv(tree, xml);
    xml.xmlDecl = tree.xmlDecl;
    xml.docTypeDecl = tree.docTypeDecl;
  };
  const XML = nf(function (text) {
    initNode(this, 1, null);
    this.nodeName = null;
    this.status = 0; this.loaded = undefined; this.ignoreWhite = false; this.contentType = "application/x-www-form-urlencoded";
    if (text !== undefined) parseInto(this, text);
  }, XP);
  R.methods(XP, {
    parseXML(text) { parseInto(this, text); },
    createElement(name) { return makeNode(XNP, 1, R.toString(name)); },
    createTextNode(v) { return makeNode(XNP, 3, R.toString(v)); },
    load(url) {
      this.loaded = false;
      player.fetchText(R.toString(url)).then((t) => { R.callMethod(this, "onData", [t]); }, () => { R.callMethod(this, "onData", [undefined]); }).finally(() => player.afterScript());
      return true;
    },
    onData(src) { if (src === undefined) { this.loaded = false; R.callMethod(this, "onLoad", [false]); return; } parseInto(this, src); this.loaded = true; R.callMethod(this, "onLoad", [true]); },
    send() { return false; }, sendAndLoad(url, target) { return R.callMethod(this, "load", [url]); },
    getBytesLoaded() { return this.loaded ? 1 : 0; }, getBytesTotal() { return 1; },
    addRequestHeader() {},
  });
  def("XMLNode", XMLNode);
  def("XML", XML);

  // LoadVars
  const LVP = Object.create(OP);
  const LoadVars = nf(function () {}, LVP);
  R.methods(LVP, {
    load(url) {
      player.fetchText(R.toString(url)).then((t) => R.callMethod(this, "onData", [t]), () => R.callMethod(this, "onData", [undefined])).finally(() => player.afterScript());
      return true;
    },
    onData(src) { if (src === undefined) { R.callMethod(this, "onLoad", [false]); return; } R.callMethod(this, "decode", [src]); this.loaded = true; R.callMethod(this, "onLoad", [true]); },
    decode(s) { for (const part of R.toString(s).split("&")) { if (!part) continue; const [k, v = ""] = part.split("="); try { this[decodeURIComponent(k.replace(/\+/g, " "))] = decodeURIComponent(v.replace(/\+/g, " ")); } catch { this[k] = v; } } },
    toString() { return Object.keys(this).map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(R.toString(this[k]))}`).join("&"); },
    send() { return false; }, sendAndLoad(url, target) { return R.callMethod(target, "load", [url]); },
    getBytesLoaded() { return 1; }, getBytesTotal() { return 1; }, addRequestHeader() {},
  });
  def("LoadVars", LoadVars);
}
