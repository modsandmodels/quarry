import "./italian.ts";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { inspect, JsonNumbers } from "../src/core/modelfile.ts";
import { tempHome } from "./helpers.ts";

const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
const u64 = (n: number) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
const str = (s: string) => Buffer.concat([u64(Buffer.byteLength(s)), Buffer.from(s)]);
const kv = (k: string, type: number, ...v: Buffer[]) => Buffer.concat([str(k), u32(type), ...v]);

/** A header far larger than the 64 KB window, with values before and after a big vocabulary. */
function gguf() {
  const words = Array.from({ length: 30_000 }, (_, i) => str(`parola-è-${i}`));
  const meta = [
    kv("general.architecture", 8, str("prova")), kv("chat", 8, str("x".repeat(200_000))), kv("tokens", 9, u32(8), u64(words.length), ...words),
    kv("scores", 9, u32(6), u64(50_000), Buffer.alloc(200_000)), kv("nested", 9, u32(9), u64(2), u32(4), u64(1), u32(7), u32(8), u64(1), str("a")),
    kv("flag", 7, Buffer.from([1])), kv("prova.context_length", 4, u32(40_960)), kv("prova.expert_count", 4, u32(8)),
  ];
  const tensors = [0, 640].map((at, i) => Buffer.concat([str(`t${i}`), u32(2), u64(4), u64(4), u32(0), u64(at)]));
  return Buffer.concat([Buffer.from("GGUF"), u32(3), u64(tensors.length), u64(meta.length), ...meta, ...tensors, Buffer.alloc(1000)]);
}

test("intestazione GGUF più grande della finestra: valori giusti, troncamenti riconosciuti ovunque", async (t) => {
  const dir = await tempHome(t), file = path.join(dir, "m.gguf"), whole = gguf();
  await fs.writeFile(file, whole);
  assert.deepEqual(await inspect(file), { sizeBytes: whole.length, architecture: "prova", contextLength: 40_960, moe: true });
  for (const n of [5, 30, 70_000, 65_536 + 24, 400_000, whole.length - 1050, whole.length - 900]) {
    await fs.writeFile(file, whole.subarray(0, n));
    assert.match((await inspect(file)).problem ?? "nessuno", /^File incompleto/, `troncato a ${n}`);
  }
});

test("numeri da un JSON, qualunque sia il punto in cui i blocchi lo spezzano", () => {
  const text = JSON.stringify({ a: { "x.context_length": 1 }, s: "gguf_kv\":{\"x.context_length\":2", gguf_kv: { t: ["a\"b\\", "}", { "x.context_length": 3 }], "q\"": 4, "x.context_length": 262144, neg: -1.5e3, no: true, v: "9", "x.expert_count": 0 }, "x.context_length": 5 });
  const raw = Buffer.from(text);
  for (const step of [1, 2, 3, 7, 64, raw.length]) {
    const j = new JsonNumbers("gguf_kv");
    for (let i = 0; i < raw.length; i += step) j.push(raw.subarray(i, i + step));
    assert.equal(j.done, true);
    assert.equal(j.found["x.context_length"], 262144);
    assert.deepEqual([j.found.neg, j.found["x.expert_count"], j.found.v, j.found.no], [-1500, 0, undefined, undefined]);
  }
});
