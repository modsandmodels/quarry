import "./italian.ts";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { findModelFiles, inspect } from "../src/core/modelfile.ts";
import { tempHome } from "./helpers.ts";

const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
const u64 = (n: number) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
const str = (s: string) => Buffer.concat([u64(s.length), Buffer.from(s)]);
const gguf = (experts: number, offset: number) => Buffer.concat([
  Buffer.from("GGUF"), u32(3), u64(1), u64(4),
  str("general.architecture"), u32(8), str("qwen4"),
  str("tokenizer.tokens"), u32(9), u32(8), u64(2), str("a"), str("b"),
  str("qwen4.context_length"), u32(4), u32(4096), str("qwen4.expert_count"), u32(4), u32(experts),
  str("t"), u32(1), u64(4), u32(0), u64(offset),
]);

test("GGUF: metadati, file corrotti, troncati e parti mancanti", async (t) => {
  const d = await tempHome(t), w = async (n: string, b: Buffer | string) => { const p = path.join(d, n); await fs.writeFile(p, b); return p; };
  const good = await inspect(await w("ok.gguf", Buffer.concat([gguf(8, 0), Buffer.alloc(64)])));
  assert.deepEqual([good.problem, good.contextLength, good.moe], [undefined, 4096, true]);
  assert.equal((await inspect(await w("denso.gguf", Buffer.concat([gguf(0, 0), Buffer.alloc(64)])))).moe, false);
  assert.match((await inspect(await w("html.gguf", "<html>"))).problem!, /corrotto/);
  assert.match((await inspect(await w("vuoto.gguf", ""))).problem!, /corrotto/);
  assert.match((await inspect(await w("meta.gguf", gguf(8, 0).subarray(0, 60)))).problem!, /incompleto/);
  assert.match((await inspect(await w("dati.gguf", gguf(8, 1e6)))).problem!, /incompleto/);
  assert.match((await inspect(await w("m-00001-of-00002.gguf", Buffer.concat([gguf(8, 0), Buffer.alloc(9)])))).problem!, /00002-of-00002/);
  assert.match((await inspect(path.join(d, "no.gguf"))).problem!, /non trovato/);
});

test("Basalt: intestazione e dimensione dichiarata", async (t) => {
  const d = await tempHome(t), f = path.join(d, "m.basalt"), head = (n: number) => Buffer.concat([Buffer.from("BASALTMF"), u32(2), u32(1), u64(n)]);
  await fs.writeFile(f, head(24)); assert.match((await inspect(f)).problem!, /troncata/);
  await fs.writeFile(f, Buffer.concat([head(64), Buffer.alloc(40)])); assert.equal((await inspect(f)).problem, undefined);
  const meta = Buffer.from('{"gguf_kv":{"q.context_length":8192,"q.expert_count":4}}'), section = Buffer.alloc(128);
  section.write("meta"); section.writeBigUInt64LE(192n, 64); section.writeBigUInt64LE(BigInt(meta.length), 72);
  await fs.writeFile(f, Buffer.concat([head(192 + meta.length), Buffer.alloc(40), section, meta]));
  assert.deepEqual(await inspect(f), { sizeBytes: 192 + meta.length, architecture: "q", contextLength: 8192, moe: true, parts: ["meta"] });
  await fs.writeFile(f, head(9999)); assert.match((await inspect(f)).problem!, /incompleto/);
  await fs.writeFile(f, "x"); assert.match((await inspect(f)).problem!, /corrotto/);
});

test("scansione: prime parti, niente proiettori né cartelle nascoste", async (t) => {
  const d = await tempHome(t);
  await fs.mkdir(path.join(d, ".cache")); await fs.mkdir(path.join(d, "sub"));
  for (const n of ["a.gguf", "b-00001-of-00002.gguf", "b-00002-of-00002.gguf", "mmproj-a.gguf", ".cache/c.gguf", "sub/p-01.basalt", "sub/p-02.basalt", "strata-x.json", "nota.txt"]) await fs.writeFile(path.join(d, n), "");
  assert.deepEqual((await findModelFiles(d)).map((p) => path.relative(d, p).replaceAll("\\", "/")), ["a.gguf", "b-00001-of-00002.gguf", "strata-x.json", "sub/p-01.basalt"]);
  assert.deepEqual(await findModelFiles(path.join(d, "manca")), []);
});
