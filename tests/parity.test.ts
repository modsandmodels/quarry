import "./italian.ts";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { basalt } from "../src/core/backends/basalt.ts";
import { llamacpp } from "../src/core/backends/llamacpp.ts";
import { sdcpp } from "../src/core/backends/sdcpp.ts";
import { type Cores, cpuList, linuxCores, macCores, maskFor, readWindowsCores, threadsFor, windowsCores } from "../src/core/cores.ts";
import { unknownParts } from "../src/core/pack.ts";
import { listen } from "../src/core/server.ts";
import { SETS } from "../src/core/sets.ts";
import type { Backend, Model } from "../src/core/types.ts";
import { audioGguf, studio, tempHome, until } from "./helpers.ts";
import { putStandIn } from "./stand-in.ts";

const pack = (names: string[], extra = "") => {
  const h = Buffer.alloc(64), meta = Buffer.from(`{"gguf_kv":{"mistral5.context_length":8192}}${extra}`), at = 64 + 128 * names.length;
  h.write("BASALTMF"); h.writeUInt32LE(2, 8); h.writeUInt32LE(names.length, 12); h.writeBigUInt64LE(BigInt(at + meta.length), 16);
  return Buffer.concat([h, ...names.map((n) => { const s = Buffer.alloc(128); s.write(n); if (n === "meta") { s.writeBigUInt64LE(BigInt(at), 64); s.writeBigUInt64LE(BigInt(meta.length), 72); } return s; }), meta]);
};

test("core P ed E: riconosciuti dove ci sono, niente dove sono tutti uguali", async (t) => {
  const sys = async (files: Record<string, string>) => { const d = await tempHome(t); for (const [f, x] of Object.entries(files)) { await fs.mkdir(path.dirname(path.join(d, f)), { recursive: true }); await fs.writeFile(path.join(d, f), x); } return linuxCores(d); };
  const cpu = (f: string, l: string[]) => Object.fromEntries(l.map((x, i) => [`system/cpu/cpu${i}/${f}`, x]));
  assert.deepEqual(cpuList("0-2,5\n"), [0, 1, 2, 5]);
  // Two fast cores with two threads each, two small ones, one more that saves power.
  const intel = await sys({ "system/cpu/online": "0-6\n", "cpu_core/cpus": "0-3\n", "cpu_atom/cpus": "4-5\n", "cpu_lowpower/cpus": "6\n", ...cpu("topology/thread_siblings_list", ["0-1", "0-1", "2-3", "2-3", "4", "5", "6"]) });
  assert.deepEqual(intel, { performance: [0, 1, 2, 3], efficiency: [4, 5, 6], performanceCores: 2, efficiencyCores: 3 });
  const arm = await sys({ "system/cpu/online": "0-3", ...cpu("cpu_capacity", ["300", "300", "1024", "980"]) });
  assert.deepEqual([arm!.performance, arm!.efficiency], [[2, 3], [0, 1]]);
  assert.equal(await sys({ "system/cpu/online": "0-1", ...cpu("cpu_capacity", ["1024", "960"]) }), null);
  assert.equal(await sys({ "system/cpu/online": "0-1" }), null);
  assert.deepEqual(windowsCores("0 0 0 1\r\n0 1 0 1\r\n0 2 2 0\r\n"), { performance: [0, 1], efficiency: [2], performanceCores: 1, efficiencyCores: 1 });
  assert.equal(windowsCores("0 0 0 0\r\n0 1 1 0\r\n"), null);
  assert.equal(windowsCores(""), null);
  assert.deepEqual(macCores("4\n6\n4\n6\n"), { performance: [6, 7, 8, 9], efficiency: [0, 1, 2, 3, 4, 5], performanceCores: 4, efficiencyCores: 6 });
  assert.equal(macCores("8\n"), null);
});

test("core su Windows vero: il sistema elenca ogni processore", { skip: process.platform !== "win32" }, async () => {
  const rows = (await readWindowsCores() ?? "").trim().split(/\r?\n/);
  assert.equal(rows.length, os.cpus().length, rows.join("|"));
  assert.ok(rows.every((r) => /^\d+ \d+ \d+ \d+$/.test(r)), rows.join("|"));
});

test("core P ed E: ogni motore riceve ciò che sa usare, e la scelta a mano vince", async (t) => {
  const cores: Cores = { performance: [0, 1, 2, 3], efficiency: [4, 5], performanceCores: 2, efficiencyCores: 2 };
  const args = (b: Backend, choice: "performance" | "all" | null, own: object = {}) => b.launch({ binary: "x", model: { id: "m", path: "m" } as Model, port: 1, options: { ...Object.fromEntries(b.options.map((o) => [o.key, o.default])), ...own }, ...(choice ? { cores: { choice, cores } } : {}) }).args.join(" ");
  assert.deepEqual([threadsFor({ choice: "performance", cores }), threadsFor({ choice: "all", cores }), maskFor({ choice: "performance", cores }), maskFor({ choice: "all", cores })], [2, 4, "0xf", "0x3f"]);
  for (const b of [basalt, llamacpp, sdcpp]) assert.doesNotMatch(args(b, null), /threads|pool|mask/);
  assert.match(args(llamacpp, "performance"), process.platform === "darwin" ? /--threads 2/ : /--threads 2 --cpu-mask 0xf/);
  assert.match(args(llamacpp, "performance", { threads: 7 }), /--threads 7/);
  assert.match(args(basalt, "performance"), /--pool-affinity p-cores/);
  assert.match(args(basalt, "all"), /--pool-affinity all/);
  assert.equal(args(basalt, "all", { extraArgs: "--pool-affinity auto" }).match(/--pool-affinity/g)!.length, 1);
  assert.match(args(sdcpp, "all"), /--threads 4/);
  const s = await studio(t, {});
  s.q.cores = cores;
  assert.deepEqual((await s.call("/api/settings", { cores: "performance" }, "PATCH")).json.settings.cores, "performance");
  assert.deepEqual((await s.call("/api/state")).json.cores, { performance: 2, efficiency: 2 });
  assert.equal((await s.call("/api/settings", { cores: "veloci" }, "PATCH")).status, 400);
});

test("KV: si vedono tutte; quelle non ufficiali restano sceglibili", async (t) => {
  const kv = basalt.options.find((o) => o.key === "kv")!;
  for (const [a, l] of Object.entries(kv.official!)) assert.ok(l.every((x) => kv.choices!.includes(x)), a);
  const s = await studio(t, {}), file = path.join(s.dir, "m.basalt");
  await fs.writeFile(file, pack(["meta"]));
  const { id } = (await s.call("/api/models", { path: file })).json, m = (await s.call("/api/state")).json.models.find((x: any) => x.id === id);
  assert.equal(m.architecture, "mistral5");
  assert.ok(!kv.official![m.architecture]!.includes("nvfp4"));
  assert.equal((await s.call(`/api/models/${id}`, { options: { kv: "nvfp4" } }, "PATCH")).status, 200);
  assert.match(basalt.launch({ binary: "x", model: s.q.models.find((x) => x.id === id)!, port: 1, options: s.q.models.find((x) => x.id === id)!.options }).args.join(" "), /--kv nvfp4/);
});

test("Basalt: una parte che il motore non conosce si nota, anche a cavallo di due letture", async (t) => {
  const s = await studio(t, {}), bin = path.join(s.home, "basalt", "bin"), edge = 4 << 20;
  const big = Buffer.alloc(edge * 2 + 50); big.write("\0dense\0", 10); big.write("\0stq.layout\0", edge - 4); big.write("\0xdense_stq\0", 100);
  await fs.mkdir(path.join(s.home, "basalt", "serve"), { recursive: true }); await fs.mkdir(bin);
  await fs.writeFile(path.join(s.home, "basalt", "serve", "a.py"), 'X = "meta"\n');
  await fs.writeFile(path.join(bin, "prova"), big);
  assert.deepEqual(await unknownParts(path.join(bin, "prova"), ["dense", "stq.layout", "dense_stq", "meta", "mtp/dense"]), ["dense_stq"]);
  assert.deepEqual(await unknownParts(path.join(bin, "manca"), ["dense"]), []);
  // The whole way: a note in the list, and in the reason when the load fails.
  await putStandIn(bin, "basalt", 'if (process.argv[2] === "--version") console.log("basalt 0.10.0"); else { console.error("basalt: error: format not known"); process.exit(1); } // dense meta');
  await s.call("/api/settings", { backends: { basalt: path.join(s.home, "basalt") } }, "PATCH");
  const file = path.join(s.dir, "nuovo.basalt"); await fs.writeFile(file, pack(["dense", "dense_stq", "meta"]));
  const { id } = (await s.call("/api/models", { path: file })).json, m = s.q.models.find((x) => x.id === id)!;
  assert.match(m.notice!, /Basalt 0\.10\.0 non conosce.*\(dense_stq\)/);
  assert.equal(m.problem, undefined);
  s.q.engines.updates.basalt = { tag: "v0.12.0", at: "" };
  const r = await s.call("/api/load", { model: id });
  assert.match(r.text, /format not known.*dense_stq.*v0\.12\.0/);
});

test("immagini e voce: un set si scarica da più repository e diventa un modello pronto", async (t) => {
  const s = await studio(t, {}), sha = "b".repeat(40), files = new Map<string, Buffer>();
  for (const x of SETS) for (const f of x.files) files.set(`${f.repo}/${f.path}`, x.kind === "speech" ? audioGguf(f.role ? "qwen3_forced_aligner" : x.id === "drama-3" ? "fish_drama3" : "ming3_tts") : Buffer.from(f.role ? `${f.path}` : "GGUF"));
  files.set("leejet/Z-Image-Turbo-GGUF/altro.gguf", Buffer.from("x"));
  const hub = http.createServer((req, res) => {
    const url = decodeURIComponent(new URL(req.url!, "http://x").pathname), tree = /^\/api\/models\/([^/]+\/[^/]+)\/tree\//.exec(url), file = /^\/([^/]+\/[^/]+)\/resolve\/b{40}\/(.+)$/.exec(url), json = (o: unknown) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(o)); };
    if (tree) return json([...files].filter(([k]) => k.startsWith(`${tree[1]}/`)).map(([k, b]) => ({ type: "file", path: k.slice(tree[1]!.length + 1), lfs: { oid: createHash("sha256").update(b).digest("hex"), size: b.length } })));
    if (url.startsWith("/api/models/")) return json({ sha });
    const b = file && files.get(`${file[1]}/${file[2]}`);
    res.writeHead(b ? 206 : 404, b ? { "content-range": `bytes 0-${b.length - 1}/${b.length}` } : {}); res.end(b ?? "");
  });
  s.q.hub.base = `http://127.0.0.1:${await listen(hub, 0)}`;
  t.after(() => { hub.closeAllConnections(); hub.close(); });
  assert.equal((await s.call("/api/hub/sets", { id: "z-image-turbo" })).status, 409); // no folder yet
  await s.call("/api/settings", { modelDirs: [s.dir] }, "PATCH");
  assert.equal((await s.call("/api/hub/sets", { id: "nessuno" })).status, 404);
  const get = async (id: string) => { const r = await s.call("/api/hub/sets", { id }); assert.equal(r.status, 200, r.text); await until(() => s.q.downloads.list().every((d) => d.status === "done" || d.status === "error")); assert.equal(s.q.downloads.list().at(-1)!.error, null); };
  await get("z-image-turbo");
  const m = s.q.models.find((x) => x.name === "Z-Image Turbo")!, at = (...p: string[]) => path.join(s.dir, "Z-Image-Turbo", ...p);
  assert.deepEqual([m.kind, m.backend, m.path, m.options.llm, m.options.vae, m.options.steps, m.options.cfg], ["image", "stable-diffusion.cpp", at("z_image_turbo-Q8_0.gguf"), at("Qwen3-4B-Instruct-2507-Q4_K_M.gguf"), at("split_files", "vae", "ae.safetensors"), 8, 1]);
  assert.equal(s.q.models.length, 1); // its text encoder is not a model to talk to
  await get("drama-3"); await get("ming-3-tts");
  assert.deepEqual(s.q.models.filter((x) => x.kind === "speech").map((x) => [x.name, x.problem, path.basename(String(x.options.aligner))]), [["Drama 3", undefined, "qwen3-forced-aligner-0.6b-q8_0.gguf"], ["Ming 3.0 TTS", undefined, "qwen3-forced-aligner-0.6b-q8_0.gguf"]]);
  // Again over the same files: nothing twice, and what the user changed stays.
  await s.call(`/api/models/${m.id}`, { name: "Mia" }, "PATCH");
  await get("z-image-turbo");
  assert.deepEqual(s.q.models.filter((x) => x.kind === "image").map((x) => x.name), ["Mia"]);
  files.delete("Comfy-Org/z_image_turbo/split_files/vae/ae.safetensors");
  assert.match((await s.call("/api/hub/sets", { id: "z-image-turbo" })).text, /non è più in/);
});
