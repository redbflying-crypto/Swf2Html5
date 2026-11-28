// Helpers to build small SWF files in memory for tests.
import zlib from "node:zlib";

export class BitWriter {
  constructor() { this.bytes = []; this.cur = 0; this.n = 0; }
  ub(v, bits) { for (let i = bits - 1; i >= 0; i--) { this.cur = (this.cur << 1) | ((v >> i) & 1); if (++this.n === 8) this.flush(); } return this; }
  sb(v, bits) { return this.ub(v < 0 ? v + 2 ** bits : v, bits); }
  flush() { if (this.n) { this.bytes.push((this.cur << (8 - this.n)) & 0xff); this.cur = 0; this.n = 0; } }
  done() { this.flush(); return Buffer.from(this.bytes); }
}
export const rect = (x0, x1, y0, y1) => new BitWriter().ub(16, 5).sb(x0, 16).sb(x1, 16).sb(y0, 16).sb(y1, 16).done();
export const u16 = (v) => { const b = Buffer.alloc(2); b.writeUInt16LE(v); return b; };
export const tag = (code, body = Buffer.alloc(0)) => Buffer.concat([u16((code << 6) | body.length), body]);
export const cstr = (s) => Buffer.from(s + "\0", "utf8");

/** Shape records: red-filled region (line right, line down, curve back to origin). */
export function triangleRecords() {
  return new BitWriter()
    .ub(1, 4).ub(0, 4)                                           // NumFillBits=1, NumLineBits=0
    .ub(0, 1).ub(0, 1).ub(0, 1).ub(1, 1).ub(0, 1).ub(1, 1)        // style change: fill1 + moveTo
    .ub(1, 5).sb(0, 1).sb(0, 1)                                  // moveTo(0,0)
    .ub(1, 1)                                                    // fill1 = 1
    .ub(1, 1).ub(1, 1).ub(10, 4).ub(0, 1).ub(0, 1).sb(100, 12)   // horizontal line dx=100
    .ub(1, 1).ub(1, 1).ub(10, 4).ub(0, 1).ub(1, 1).sb(100, 12)   // vertical line dy=100
    .ub(1, 1).ub(0, 1).ub(10, 4).sb(-50, 12).sb(0, 12).sb(-50, 12).sb(-100, 12) // curve back to (0,0)
    .ub(0, 6)                                                    // end of shape
    .done();
}

/** Two-frame SWF: frame 1 places shape #1 as "box" and runs trace("hello"); stop(); frame 2 removes it. */
export function buildSwf({ compressed = false } = {}) {
  const shape = Buffer.concat([u16(1), rect(0, 100, 0, 100), Buffer.from([1, 0x00, 255, 0, 0, 0]), triangleRecords()]);
  const matrix = new BitWriter().ub(0, 1).ub(0, 1).ub(0, 5).done();
  const place = Buffer.concat([Buffer.from([0x26]), u16(1), u16(1), matrix, cstr("box")]);
  const push = Buffer.concat([Buffer.from([0x96]), u16(7), Buffer.from([0]), cstr("hello")]);
  const action = Buffer.concat([push, Buffer.from([0x26, 0x07, 0x00])]); // Trace, Stop, End
  const body = Buffer.concat([
    rect(0, 1000, 0, 800), u16(24 << 8), u16(2),
    tag(9, Buffer.from([0x11, 0x22, 0x33])),
    tag(2, shape),
    tag(26, place),
    tag(12, action),
    tag(1),
    tag(28, u16(1)),
    tag(43, cstr("end")),
    tag(1),
    tag(0),
  ]);
  const len = Buffer.alloc(4); len.writeUInt32LE(8 + body.length);
  const head = Buffer.concat([Buffer.from(compressed ? "CWS" : "FWS", "latin1"), Buffer.from([9]), len]);
  return Buffer.concat([head, compressed ? zlib.deflateSync(body) : body]);
}
