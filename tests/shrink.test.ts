import "./italian.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { crc32, deflateSync, inflateSync } from "node:zlib";
import { shrink } from "../src/core/shrink.ts";

/** A PNG whose rows use every filter in turn. */
function make(w: number, h: number, n: number, at: (x: number, y: number, c: number) => number): Buffer {
  const px = Buffer.alloc(w * h * n), raw = Buffer.alloc((w * n + 1) * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let c = 0; c < n; c++) px[(y * w + x) * n + c] = at(x, y, c);
  for (let y = 0; y < h; y++) {
    raw[y * (w * n + 1)] = y % 5;
    for (let i = 0; i < w * n; i++) {
      const g = (yy: number, ii: number) => (yy < 0 || ii < 0 ? 0 : px[yy * w * n + ii]!), a = g(y, i - n), b = g(y - 1, i), c = i < n ? 0 : g(y - 1, i - n), p = a + b - c;
      const near = Math.abs(p - a) <= Math.abs(p - b) && Math.abs(p - a) <= Math.abs(p - c) ? a : Math.abs(p - b) <= Math.abs(p - c) ? b : c;
      raw[y * (w * n + 1) + 1 + i] = g(y, i) - [0, a, b, (a + b) >> 1, near][y % 5]!;
    }
  }
  const chunk = (t: string, d: Buffer) => { const x = Buffer.concat([Buffer.from(t), d]), l = Buffer.alloc(4), c = Buffer.alloc(4); l.writeUInt32BE(d.length); c.writeUInt32BE(crc32(x)); return Buffer.concat([l, x, c]); };
  const head = Buffer.alloc(13); head.writeUInt32BE(w); head.writeUInt32BE(h, 4); head[8] = 8; head[9] = { 1: 0, 2: 4, 3: 2, 4: 6 }[n]!;
  const z = deflateSync(raw), half = z.length >> 1;
  return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", head), chunk("IDAT", z.subarray(0, half)), chunk("IDAT", z.subarray(half)), chunk("IEND", Buffer.alloc(0))]);
}
function read(b: Buffer) {
  const w = b.readUInt32BE(16), h = b.readUInt32BE(20), size = b.readUInt32BE(33);
  assert.equal(b.toString("latin1", 37, 41), "IDAT");
  assert.equal(b.readUInt32BE(41 + size), crc32(b.subarray(37, 41 + size)));
  const raw = inflateSync(b.subarray(41, 41 + size));
  assert.equal(raw.length, (w * 3 + 1) * h);
  return { w, h, at: (x: number, y: number) => [...raw.subarray(y * (w * 3 + 1) + 1 + x * 3, y * (w * 3 + 1) + 4 + x * 3)] };
}

test("rimpicciolire: media esatta, proporzioni, ogni filtro e tipo di PNG", async () => {
  const half = read(await shrink(make(40, 20, 3, (x, y, c) => (x * 5 + y * 3 + c * 7) % 256), 10));
  assert.deepEqual([half.w, half.h], [20, 10]);
  for (const [x, y] of [[0, 0], [7, 4], [19, 9]] as const) for (const c of [0, 1, 2]) {
    const mean = [0, 1, 2, 3].reduce((s, i) => s + (((x * 2 + (i & 1)) * 5 + (y * 2 + (i >> 1)) * 3 + c * 7) % 256), 0) / 4;
    assert.ok(Math.abs(half.at(x, y)[c]! - mean) <= 0.51, `${x},${y},${c}`);
  }
  for (const n of [1, 2, 3, 4]) for (const [w, h, s] of [[37, 23, 10], [23, 37, 22], [64, 48, 47], [100, 7, 3]] as const) {
    const flat = read(await shrink(make(w, h, n, (_x, _y, c) => 200 - c * 20), s));
    assert.equal(Math.min(flat.w, flat.h), s);
    assert.ok(Math.abs(flat.w / flat.h / (w / h) - 1) < 0.05);
    for (const [x, y] of [[0, 0], [flat.w - 1, flat.h - 1], [flat.w >> 1, flat.h >> 1]] as const) assert.deepEqual(flat.at(x, y), n < 3 ? [200, 200, 200] : [200, 180, 160], `${n} ${w}x${h}`);
  }
});

test("rimpicciolire: lascia com'è ciò che è già piccolo o che non sa leggere, rifiuta i file monchi", async () => {
  const small = make(12, 10, 3, () => 9);
  assert.equal(await shrink(small, 10), small);
  const deep = Buffer.from(make(40, 40, 3, () => 9)); deep[24] = 16;
  assert.equal(await shrink(deep, 10), deep);
  await assert.rejects(shrink(make(40, 40, 3, (x, y) => x * y).subarray(0, 80), 10));
});
