// Bitmap decoding: SWF bitmap characters to PNG or JPEG files (no dependencies).
import zlib from "node:zlib";

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}

/** Encode RGBA (or grayscale when channels=1) pixels as PNG. */
export function encodePng(width, height, pixels, channels = 4) {
  const stride = width * channels;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    pixels.copy ? pixels.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride)
      : raw.set(pixels.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = channels === 4 ? 6 : 0; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** Decode DefineBitsLossless/Lossless2 to straight (non-premultiplied) RGBA. */
export function decodeLossless(bm) {
  const { width: w, height: h, bmFormat, alpha } = bm;
  const data = zlib.inflateSync(bm.z);
  const out = Buffer.alloc(w * h * 4);
  if (bmFormat === 3) {
    const csize = alpha ? 4 : 3;
    const table = data.subarray(0, bm.colorTableSize * csize);
    const rowLen = (w + 3) & ~3;
    const px = data.subarray(bm.colorTableSize * csize);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = px[y * rowLen + x], o = (y * w + x) * 4;
      out[o] = table[i * csize]; out[o + 1] = table[i * csize + 1]; out[o + 2] = table[i * csize + 2];
      out[o + 3] = alpha ? table[i * csize + 3] : 255;
    }
  } else if (bmFormat === 4) {
    const rowLen = (w * 2 + 3) & ~3;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const v = data.readUInt16BE(y * rowLen + x * 2), o = (y * w + x) * 4;
      out[o] = ((v >> 10) & 31) * 255 / 31; out[o + 1] = ((v >> 5) & 31) * 255 / 31; out[o + 2] = (v & 31) * 255 / 31; out[o + 3] = 255;
    }
  } else if (bmFormat === 5) {
    for (let i = 0; i < w * h; i++) {
      const a = alpha ? data[i * 4] : 255;
      let r = data[i * 4 + 1], g = data[i * 4 + 2], b = data[i * 4 + 3];
      if (alpha && a > 0 && a < 255) { r = Math.min(255, Math.round(r * 255 / a)); g = Math.min(255, Math.round(g * 255 / a)); b = Math.min(255, Math.round(b * 255 / a)); }
      out[i * 4] = r; out[i * 4 + 1] = g; out[i * 4 + 2] = b; out[i * 4 + 3] = a;
    }
  } else throw new Error(`Unknown lossless bitmap format ${bmFormat}`);
  return out;
}

/** Read width/height from JPEG, PNG or GIF bytes. */
export function imageSize(d) {
  if (d[0] === 0x89 && d[1] === 0x50) return { width: d.readUInt32BE(16), height: d.readUInt32BE(20) };
  if (d[0] === 0x47 && d[1] === 0x49) return { width: d.readUInt16LE(6), height: d.readUInt16LE(8) };
  let i = 2;
  while (i < d.length) {
    if (d[i] !== 0xff) { i++; continue; }
    const m = d[i + 1];
    if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { i += 2; continue; }
    const len = d.readUInt16BE(i + 2);
    if ((m >= 0xc0 && m <= 0xc3) || (m >= 0xc5 && m <= 0xc7) || (m >= 0xc9 && m <= 0xcb) || (m >= 0xcd && m <= 0xcf)) {
      return { height: d.readUInt16BE(i + 5), width: d.readUInt16BE(i + 7) };
    }
    i += 2 + len;
  }
  return null;
}

/**
 * Convert a bitmap character into files.
 * Returns { ext, data, width, height, alphaPng? } where alphaPng is a grayscale mask for JPEG+alpha.
 */
export function bitmapToFile(bm) {
  if (bm.format === "lossless") {
    const rgba = decodeLossless(bm);
    return { ext: "png", data: encodePng(bm.width, bm.height, rgba), width: bm.width, height: bm.height };
  }
  const size = imageSize(bm.data) ?? { width: 0, height: 0 };
  const ext = bm.format === "jpeg" ? "jpg" : bm.format;
  const res = { ext, data: bm.data, width: size.width, height: size.height };
  if (bm.alphaZ && size.width) {
    const a = zlib.inflateSync(bm.alphaZ);
    if (a.length >= size.width * size.height) res.alphaPng = encodePng(size.width, size.height, a.subarray(0, size.width * size.height), 1);
  }
  return res;
}
