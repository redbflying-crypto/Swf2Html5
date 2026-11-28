// Low-level SWF byte/bit reader.
export class Reader {
  constructor(buf, pos = 0, end = buf.length) {
    this.b = buf;
    this.pos = pos;
    this.end = end;
    this.bitPos = 0; // bits consumed in current byte (0 = aligned)
    this.bitByte = 0;
  }
  align() { this.bitPos = 0; }
  eof() { return this.pos >= this.end; }
  u8() { this.align(); return this.b[this.pos++]; }
  u16() { this.align(); const v = this.b.readUInt16LE(this.pos); this.pos += 2; return v; }
  s16() { this.align(); const v = this.b.readInt16LE(this.pos); this.pos += 2; return v; }
  u32() { this.align(); const v = this.b.readUInt32LE(this.pos); this.pos += 4; return v; }
  s32() { this.align(); const v = this.b.readInt32LE(this.pos); this.pos += 4; return v; }
  f32() { this.align(); const v = this.b.readFloatLE(this.pos); this.pos += 4; return v; }
  fixed() { return this.s32() / 65536; }
  fixed8() { return this.s16() / 256; }
  // AVM1 double: two little-endian 32-bit words, high word first.
  f64swf() {
    this.align();
    const t = Buffer.alloc(8);
    this.b.copy(t, 4, this.pos, this.pos + 4);
    this.b.copy(t, 0, this.pos + 4, this.pos + 8);
    this.pos += 8;
    return t.readDoubleLE(0);
  }
  bytes(n) { this.align(); const v = this.b.subarray(this.pos, this.pos + n); this.pos += n; return v; }
  rest() { return this.bytes(this.end - this.pos); }
  str() {
    this.align();
    let e = this.pos;
    while (e < this.end && this.b[e] !== 0) e++;
    const s = this.b.toString("utf8", this.pos, e);
    this.pos = e + 1;
    return s;
  }
  ub(n) {
    let v = 0;
    for (let i = 0; i < n; i++) {
      if (this.bitPos === 0) { this.bitByte = this.b[this.pos++]; }
      v = v * 2 + ((this.bitByte >> (7 - this.bitPos)) & 1);
      this.bitPos = (this.bitPos + 1) & 7;
    }
    return v;
  }
  sb(n) {
    if (n === 0) return 0;
    const v = this.ub(n);
    return v >= 2 ** (n - 1) ? v - 2 ** n : v;
  }
  fb(n) { return this.sb(n) / 65536; }
  bit() { return this.ub(1) === 1; }
  rect() {
    this.align();
    const n = this.ub(5);
    const r = { xmin: this.sb(n), xmax: this.sb(n), ymin: this.sb(n), ymax: this.sb(n) };
    this.align();
    return r;
  }
  matrix() {
    this.align();
    const m = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };
    if (this.bit()) { const n = this.ub(5); m.a = this.fb(n); m.d = this.fb(n); }
    if (this.bit()) { const n = this.ub(5); m.b = this.fb(n); m.c = this.fb(n); }
    const n = this.ub(5);
    m.tx = this.sb(n); m.ty = this.sb(n);
    this.align();
    return m;
  }
  cxform(withAlpha) {
    this.align();
    const hasAdd = this.bit(), hasMult = this.bit();
    const n = this.ub(4);
    const c = { rm: 1, gm: 1, bm: 1, am: 1, ra: 0, ga: 0, ba: 0, aa: 0 };
    if (hasMult) { c.rm = this.sb(n) / 256; c.gm = this.sb(n) / 256; c.bm = this.sb(n) / 256; if (withAlpha) c.am = this.sb(n) / 256; }
    if (hasAdd) { c.ra = this.sb(n); c.ga = this.sb(n); c.ba = this.sb(n); if (withAlpha) c.aa = this.sb(n); }
    this.align();
    return c;
  }
  rgb() { return [this.u8(), this.u8(), this.u8(), 255]; }
  rgba() { return [this.u8(), this.u8(), this.u8(), this.u8()]; }
}
