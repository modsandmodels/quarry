import { promisify } from "node:util";
import { crc32, deflate, inflate } from "node:zlib";

const chunk = (type: string, data: Buffer): Buffer => {
  const b = Buffer.alloc(data.length + 12);
  b.writeUInt32BE(data.length); b.write(type, 4, "latin1"); data.copy(b, 8);
  b.writeUInt32BE(crc32(b.subarray(4, data.length + 8)), data.length + 8);
  return b;
};

/**
 * A PNG made smaller, `short` pixels on its short side, by averaging the pixels each new one covers. Transparency is
 * dropped. The same picture comes back when it is small enough already, or of a kind this does not read (palette, 16 bits, interlaced).
 */
export async function shrink(png: Buffer, short: number): Promise<Buffer> {
  const w = png.readUInt32BE(16), h = png.readUInt32BE(20), n = { 0: 1, 2: 3, 4: 2, 6: 4 }[png[25]!];
  if (Math.min(w, h) <= short || png[24] !== 8 || !n || png[28] !== 0) return png;
  const parts: Buffer[] = [];
  for (let at = 8; at + 12 <= png.length;) {
    const size = png.readUInt32BE(at);
    if (png.toString("latin1", at + 4, at + 8) === "IDAT") parts.push(png.subarray(at + 8, at + 8 + size));
    at += size + 12;
  }
  const row = w * n, raw = await promisify(inflate)(Buffer.concat(parts), { maxOutputLength: (row + 1) * h });
  if (raw.length !== (row + 1) * h) throw new Error("Incomplete PNG");

  const k = short / Math.min(w, h), W = Math.round(w * k), H = Math.round(h * k), grey = n < 3;
  const out = Buffer.alloc((W * 3 + 1) * H), sum = new Float32Array(W * 3), line = new Float32Array(W * 3);
  let last = new Uint8Array(row), cur = new Uint8Array(row);
  for (let y = 0, Y = 0; y < h; y++) {
    // Undo the row's filter, as the PNG standard says.
    const from = y * (row + 1), kind = raw[from]!;
    for (let i = 0; i < row; i++) {
      const v = raw[from + 1 + i]!, a = i < n ? 0 : cur[i - n]!, b = last[i]!;
      if (kind === 0) cur[i] = v; else if (kind === 1) cur[i] = v + a; else if (kind === 2) cur[i] = v + b; else if (kind === 3) cur[i] = v + ((a + b) >> 1);
      else { const c = i < n ? 0 : last[i - n]!, pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c); cur[i] = v + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c); }
    }
    // Across: each new pixel takes its share of the old ones under it.
    for (let X = 0; X < W; X++) {
      const x0 = (X * w) / W, x1 = ((X + 1) * w) / W;
      let r = 0, g = 0, b = 0;
      for (let x = Math.floor(x0); x < x1 && x < w; x++) { const s = Math.min(x + 1, x1) - Math.max(x, x0), i = x * n; r += cur[i]! * s; g += cur[grey ? i : i + 1]! * s; b += cur[grey ? i : i + 2]! * s; }
      const s = W / w; line[X * 3] = r * s; line[X * 3 + 1] = g * s; line[X * 3 + 2] = b * s;
    }
    // Down: the same, one row at a time.
    for (let y0 = y; Y < H;) {
      const end = ((Y + 1) * h) / H, s = Math.min(y + 1, end) - y0;
      for (let i = 0; i < sum.length; i++) sum[i] = sum[i]! + line[i]! * s;
      if (end > y + 1 + 1e-6) break;
      const to = Y * (W * 3 + 1) + 1;
      for (let i = 0; i < sum.length; i++) out[to + i] = Math.round((sum[i]! * H) / h);
      sum.fill(0); Y++; y0 = end;
      if (y0 >= y + 1 - 1e-6) break;
    }
    [last, cur] = [cur, last];
  }
  const head = Buffer.alloc(13); head.writeUInt32BE(W); head.writeUInt32BE(H, 4); head[8] = 8; head[9] = 2;
  return Buffer.concat([png.subarray(0, 8), chunk("IHDR", head), chunk("IDAT", await promisify(deflate)(out, { level: 1 })), chunk("IEND", Buffer.alloc(0))]);
}
