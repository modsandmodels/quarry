import "./italian.ts";
// One test for each defect found by the review of 24 December 2026.
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import http from "node:http";
import net, { type AddressInfo } from "node:net";
import path from "node:path";
import { test } from "node:test";
import { fromManifest } from "../src/core/backends/manifest.ts";
import { findBinary } from "../src/core/backends/shared.ts";
import { findProjector, inspect, JsonNumbers } from "../src/core/modelfile.ts";
import { syncOpencode } from "../src/core/opencode.ts";
import { uidOf } from "../src/core/peer.ts";
import { findTimings, imageBody, isLocal } from "../src/core/server.ts";
import { eachLimited, sleep } from "../src/core/util.ts";
import { alive, studio, tempHome, until } from "./helpers.ts";

test("chiudere Quarry durante uno scaricamento aspetta che il motore sia finito", async (t) => {
  const s = await studio(t, { a: { ignoreTerm: true } });
  await s.chat("a");
  const pid = s.q.engine.pid!, unload = s.call("/api/unload", {});
  await until(() => s.q.engine.state.status === "stopping");
  await s.q.close();
  assert.equal(alive(pid), false);
  await unload;
});

test("motore caduto con figli vivi: il successivo aspetta la pulizia e tiene il proprio registro", async (t) => {
  const s = await studio(t, { a: { crashOnReply: true, child: true }, b: {} });
  const file = path.join(s.home, "engine.json");
  const lost = s.chat("a");
  await until(() => s.q.engine.logs.some((l) => l.startsWith("child ")));
  const child = Number(s.q.engine.logs.map((l) => /^child (\d+)/.exec(l)?.[1]).find(Boolean));
  await lost;
  assert.equal((await s.chat("b")).json.from, "b");
  assert.equal(alive(child), false);
  await sleep(200);
  assert.equal(JSON.parse(await fs.readFile(file, "utf8")).pid, s.q.engine.pid);
});

test("chi se ne va non blocca né cambia il modello per gli altri", async (t) => {
  const s = await studio(t, { a: { replyMs: 700 }, b: {} });
  await s.call("/api/load", { model: "a" });
  const first = s.chat("a"), gone = new AbortController();
  await until(() => s.q.engine.state.inFlight === 1);
  const b = s.q.engine.acquire("b", gone.signal).catch(() => null), second = s.chat("a");
  await until(() => s.q.engine.state.waiting === 2);
  gone.abort();
  await b;
  await until(() => s.q.engine.state.inFlight === 2, 400); // at once, not after the first reply
  await Promise.all([first, second]);
  // Leaving while the next model is being checked: the loaded one stays.
  const pid = s.q.engine.pid, late = new AbortController(), prepare = (s.q.engine as any).deps.prepare;
  (s.q.engine as any).deps.prepare = async (id: string) => { const p = await prepare(id); late.abort(); return p; };
  await assert.rejects(s.q.engine.acquire("b", late.signal));
  await sleep(100);
  assert.equal(s.q.engine.pid, pid);
});

/** An engine whose replies are written by hand. */
async function raw(reply: (s: net.Socket) => void) {
  const server = net.createServer((s) => { s.on("error", () => {}); s.once("data", () => reply(s)); }).listen(0, "127.0.0.1");
  await until(() => server.address());
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => server.close() };
}

test("risposta spezzata a metà: un solo errore, nessuna richiesta appesa", async (t) => {
  const s = await studio(t, { a: { loadMs: 200 } }, { waitNoticeMs: 20 });
  for (const status of ["200 OK", "500 Error"]) {
    const engine = await raw((c) => { c.write(`HTTP/1.1 ${status}\r\ncontent-type: text/event-stream\r\ncontent-length: 5000\r\n\r\ndata: {}\n\n`); setTimeout(() => c.destroy(), 60); });
    t.after(engine.close);
    const acquire = s.q.engine.acquire.bind(s.q.engine);
    s.q.engine.acquire = async (...a) => ({ ...await acquire(...a), baseUrl: engine.url });
    await s.call("/api/unload", {});
    const r = await s.chat("a", { stream: true });
    s.q.engine.acquire = acquire;
    assert.equal(r.text.match(/server_error/g)?.length, 1, status);
    await until(() => s.q.engine.state.inFlight === 0, 1000);
  }
});

test("un client che non legge gli eventi riceve solo l'ultimo stato, senza accumulo", async (t) => {
  const s = await studio(t, { a: {} });
  const c = net.connect(Number(new URL(s.base).port), "127.0.0.1");
  t.after(() => c.destroy());
  c.write("GET /api/events HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n");
  await until(() => s.q.watchers === 1);
  c.pause();
  s.q.notices.push("x".repeat(3_000_000));
  const before = process.memoryUsage().rss;
  for (let i = 0; i < 12; i++) { s.q.changed(); await sleep(110); }
  assert.ok(process.memoryUsage().rss - before < 40 << 20);
  s.q.notices.push("ultimo-stato");
  s.q.changed();
  let text = "";
  c.on("data", (d) => { text = (text + d).slice(-9_000_000); });
  c.resume();
  await until(() => text.includes("ultimo-stato"), 5000);
});

test("altri utenti e altri siti: riconosciuti", async (t) => {
  const table = "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid\n   0: 0100007F:1CF3 0100007F:D431 01 00000000:00000000 00:00000000 00000000  1000 0 1\n   1: 0100007F:D431 0100007F:1CF3 01 00000000:00000000 00:00000000 00000000  1001 0 2";
  assert.equal(uidOf(table, 0xd431, 0x1cf3), 1001);
  assert.equal(uidOf(table, 1, 0x1cf3), null);
  const s = await studio(t, {});
  assert.equal((await s.call("/api/status")).status, 200);
  const get = (site?: string) => new Promise<number>((r) => http.get(`${s.base}/api/status`, { headers: site ? { "sec-fetch-site": site } : {} }, (x) => { x.resume(); r(x.statusCode!); }));
  assert.deepEqual([await get("cross-site"), await get("same-site"), await get("same-origin"), await get("none"), await get()], [403, 403, 200, 200, 200]);
  assert.equal(isLocal({ host: "127.0.0.1:1", "sec-fetch-site": "cross-site" }), false);
});

test("file con lo stesso nome: l'identificativo non passa mai a un altro", async (t) => {
  const s = await studio(t, {}), dirs = ["x", "y"].map((d) => path.join(s.home, d));
  for (const d of dirs) { await fs.mkdir(d); await fs.writeFile(path.join(d, "strata-m.json"), "{}"); }
  await s.call("/api/settings", { modelDirs: dirs }, "PATCH");
  const before = new Map(s.q.models.map((m) => [m.path, m.id]));
  assert.equal(new Set(before.values()).size, 2);
  await s.call("/api/settings", { modelDirs: [dirs[1]] }, "PATCH");
  assert.deepEqual(s.q.models.map((m) => m.id), [before.get(path.join(dirs[1]!, "strata-m.json"))]);
  // Without its engine a model is shown, but not offered to clients.
  if (!s.q.detections.strata?.installed) assert.deepEqual((await s.call("/v1/models")).json.data, []);
});

test("impostazioni rifiutate: non cambia niente, nemmeno l'avvio automatico", async (t) => {
  const s = await studio(t, {});
  let on = false;
  s.q.autostart = { get: async () => on, set: async (v) => { on = v; } };
  assert.equal((await s.call("/api/settings", { autostart: true, port: 1 }, "PATCH")).status, 400);
  assert.equal(on, false);
  s.q.autostart.set = async () => { throw new Error("negato"); };
  await s.call("/api/settings", { autostart: true, idleMinutes: 5 }, "PATCH");
  assert.equal(s.q.store.config.idleMinutes, 0);
});

test("file incompleti scoperti prima di togliere il modello carico", async (t) => {
  const d = await tempHome(t), u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; }, u64 = (n: number) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
  const head = Buffer.concat([Buffer.from("GGUF"), u32(3), u64(1), u64(0), u64(1), Buffer.from("t"), u32(1), u64(4), u32(0), u64(0)]);
  const f = path.join(d, "a.gguf"), whole = Buffer.concat([head, Buffer.alloc(64 - head.length + 16)]);
  await fs.writeFile(f, head); assert.match((await inspect(f)).problem!, /incompleto/);
  await fs.writeFile(f, whole.subarray(0, -1)); assert.match((await inspect(f)).problem!, /incompleto/);
  await fs.writeFile(f, whole); assert.equal((await inspect(f)).problem, undefined);
  const [one, two] = [1, 2].map((i) => path.join(d, `b-0000${i}-of-00002.gguf`)) as [string, string];
  await fs.writeFile(one, whole); await fs.writeFile(two, ""); assert.match((await inspect(one)).problem!, /Parte incompleta/);
  await fs.rm(two); await fs.mkdir(two); assert.match((await inspect(one)).problem!, /Manca una parte/);
  await fs.rmdir(two); await fs.writeFile(two, whole); assert.equal((await inspect(one)).problem, undefined);
  const s = path.join(d, "strata-x.json"); await fs.writeFile(s, "{"); assert.match((await inspect(s)).problem!, /JSON/);
});

test("metadati JSON: chiavi con escape, numeri smisurati", () => {
  const read = (text: string) => { const j = new JsonNumbers("gguf_kv"); j.push(Buffer.from(text)); return j; };
  assert.equal(read('{"gguf\\u005fkv":{"x.context_length":4096}}').found["x.context_length"], 4096);
  assert.equal(read('{"gguf_kv":{"x.context_length":4096,').done, false);
  assert.deepEqual(read(`{"gguf_kv":{"a":0.${"1".repeat(5000)},"b":2}}`).found, { b: 2 });
});

test("proiettore visione: solo quello del modello giusto", async (t) => {
  const d = await tempHome(t), at = (n: string) => path.join(d, n);
  for (const n of ["qwen3vl-7b-Q6_K.gguf", "mmproj-qwen3vl-7b-F16.gguf"]) await fs.writeFile(at(n), "");
  assert.equal(await findProjector(at("qwen3vl-7b-Q6_K.gguf")), at("mmproj-qwen3vl-7b-F16.gguf"));
  await fs.writeFile(at("mistral-7b-Q4_K.gguf"), "");
  assert.equal(await findProjector(at("qwen3vl-7b-Q6_K.gguf")), at("mmproj-qwen3vl-7b-F16.gguf"));
  assert.equal(await findProjector(at("mistral-7b-Q4_K.gguf")), undefined);
});

test("LoRA fuori dalla sua cartella: rifiutata", () => {
  const body = (lora: string, loraDir = path.resolve("loras")) => () => imageBody({ prompt: "x" }, { model: { options: { lora, loraDir, steps: 1, cfg: 1 } } } as any);
  assert.throws(body("../altro.safetensors"), /dentro la cartella/);
  assert.throws(body("a.safetensors", ""), /dentro la cartella/);
  assert.doesNotThrow(body("a.safetensors"));
});

test("timings con spazi e oggetti annidati; corpo null; salute 202; file di altro nome", async (t) => {
  assert.deepEqual(findTimings('{"timings": { "a": {"b":1}, "c":2 } }'), { a: { b: 1 }, c: 2 });
  const s = await studio(t, { a: {} });
  await s.chat("a");
  assert.equal((await s.call("/v1/chat/completions", "null")).status, 400);
  const engine = await raw((c) => c.end("HTTP/1.1 202 Accepted\r\ncontent-length: 0\r\n\r\n"));
  t.after(engine.close);
  const b = fromManifest({ id: "z", executable: "z", extensions: [".z"], args: ["{port}"], health: "/ok" }, "z.json");
  assert.equal((await b.health(engine.url)).ready, false);
  assert.equal((await findBinary("llama-server", process.execPath, [""], "no")).installed, false);
});

test("OpenCode: numeri che cambierebbero fermano la scrittura", async (t) => {
  const dir = await tempHome(t), file = path.join(dir, "opencode.json"), old = process.env.QUARRY_OPENCODE_DIR;
  process.env.QUARRY_OPENCODE_DIR = dir;
  t.after(() => { if (old === undefined) delete process.env.QUARRY_OPENCODE_DIR; else process.env.QUARRY_OPENCODE_DIR = old; });
  await fs.writeFile(file, '{"x":9007199254740993}');
  await assert.rejects(syncOpencode([], 1), /numeri troppo lunghi/);
  await fs.writeFile(file, '{"x":0.1,"s":"9007199254740993","y":-1e3}');
  assert.equal(await syncOpencode([], 1), true);
});

test("molti file: pochi aperti insieme, risultati in ordine", async () => {
  let now = 0, most = 0;
  const out = await eachLimited([...Array(50).keys()], 8, async (i) => { most = Math.max(most, ++now); await sleep(1); now--; return i * 2; });
  assert.equal(most, 8);
  assert.deepEqual(out.slice(0, 3), [0, 2, 4]);
});
