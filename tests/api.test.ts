import "./italian.ts";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import path from "node:path";
import http from "node:http";
import { test } from "node:test";
import { studio, tempHome, until } from "./helpers.ts";
import { Quarry } from "../src/core/quarry.ts";
import { createServer, findTimings, imageBody, listen } from "../src/core/server.ts";
import { Store } from "../src/core/store.ts";
import { syncOpencode } from "../src/core/opencode.ts";
import { fromManifest } from "../src/core/backends/manifest.ts";
import { builtin } from "../src/core/backends/index.ts";
import { sleep, splitArgs } from "../src/core/util.ts";

test("altri siti e host estranei sono rifiutati", async (t) => {
  const s = await studio(t, { a: {} });
  assert.equal((await s.call("/api/load", { model: "a" }, "POST", { origin: "https://evil.example" })).status, 403);
  assert.equal((await s.chat("a")).status, 200);
  assert.equal((await s.call("/api/unload", "{}", "POST", { "content-type": "text/plain" })).status, 415);
  const status = await new Promise((r) => http.get(`${s.base}/api/state`, { headers: { host: "evil.example" } }, (x) => { x.resume(); r(x.statusCode); }));
  assert.equal(status, 403);
});

test("corpi non validi", async (t) => {
  const s = await studio(t, { a: {} });
  assert.equal((await s.call("/v1/chat/completions", "{")).status, 400);
  assert.equal((await s.call("/v1/chat/completions", "null")).status, 400);
  assert.equal((await s.call("/api/load", "[]")).status, 400);
  assert.equal((await s.call("/api/niente")).status, 404);
  assert.equal((await s.call("/../package.json")).status, 404);
});

test("metriche: solo quelle del motore, null per le altre", async (t) => {
  const tiered = await studio(t, { a: {} }, { metrics: "tiered" });
  assert.equal((await tiered.call("/api/status")).json.metrics.decodeTps, null);
  await tiered.chat("a");
  // Asked right after the reply, with a reading from a moment before it: the new figures, not the old ones.
  const m = (await tiered.call("/api/status")).json.metrics;
  assert.deepEqual([m.promptTps, m.decodeTps, m.expertHit, m.expertSsd, m.draftAccepted], [200, 42, 0.6, null, 0.5]);
  const plain = await studio(t, { a: {} }, { metrics: "timings" });
  await plain.chat("a", { stream: true });
  await until(() => plain.q.engine.metrics.decodeTps !== null);
  assert.deepEqual([plain.q.engine.metrics.promptTps, plain.q.engine.metrics.expertHit], [200, null]);
  await plain.call("/api/unload", {});
  assert.equal(plain.q.engine.metrics.decodeTps, null);
});

test("timings: l'ultimo oggetto completo", () => {
  assert.deepEqual(findTimings('"timings":{"a":1} x "timings":{"a":2}'), { a: 2 });
  assert.equal(findTimings('"timings":{"a":1'), null);
});

test("opzioni: salvate, validate e usate all'avvio", async (t) => {
  const s = await studio(t, { a: {} });
  assert.equal((await s.call("/api/models/a", { options: { context: -5 } }, "PATCH")).status, 400);
  assert.equal((await s.call("/api/models/a", { options: { boh: 1 } }, "PATCH")).status, 400);
  assert.equal((await s.call("/api/models/a", { options: { extraArgs: "'aperto" } }, "PATCH")).status, 200);
  assert.notEqual((await s.chat("a")).status, 200);
  await s.call("/api/models/a", { name: "Nuovo", options: { extraArgs: "--x 'due parole'" } }, "PATCH");
  assert.equal((await s.chat("a")).status, 200);
  assert.match(s.q.engine.logs[0]!, /--x due parole$/);
  assert.equal((await s.call("/api/models/a", {}, "DELETE")).status, 409);
  await s.call("/api/unload", {});
  assert.equal((await s.call("/api/models/a", {}, "DELETE")).status, 200);
  await fs.access(path.join(s.dir, "a.fake"));
});

test("configurazione corrotta: copia conservata e valori predefiniti", async (t) => {
  const home = await tempHome(t);
  await fs.writeFile(path.join(home, "config.json"), '{"port":');
  const st = new Store(home);
  await st.load();
  assert.equal(st.config.port, 7411);
  assert.ok((await fs.readdir(home)).some((f) => f.includes("corrotto")));
  await assert.rejects(st.update((c) => { c.port = 80; }), /porta/);
  await Promise.all([1, 2, 3].map((n) => st.update((c) => { c.modelDirs.push(String(n)); })));
  const again = new Store(home); await again.load();
  assert.deepEqual(again.config.modelDirs, ["1", "2", "3"]);
});

test("OpenCode: tocca solo il proprio provider, rifiuta file che non sa riscrivere", async (t) => {
  const dir = await tempHome(t), file = path.join(dir, "opencode.json");
  process.env.QUARRY_OPENCODE_DIR = dir;
  t.after(() => { delete process.env.QUARRY_OPENCODE_DIR; });
  const m: any = { id: "m", name: "M", kind: "text", options: { context: 8192 }, vision: false };
  await fs.writeFile(file, '{"mcp":{"x":1},"providers":{"local":{"a":1}},"model":"local/a"}', { mode: 0o600 });
  assert.equal(await syncOpencode([m, { ...m, id: "rotto", problem: "x" }], 7411), true);
  const c = JSON.parse(await fs.readFile(file, "utf8"));
  assert.deepEqual([c.mcp, c.providers.local, c.model, Object.keys(c.providers.quarry.models)], [{ x: 1 }, { a: 1 }, "local/a", ["m"]]);
  assert.equal(c.providers.quarry.models.m.limit.context, 8192);
  if (process.platform !== "win32") assert.equal((await fs.stat(file)).mode & 0o777, 0o600);
  assert.equal(await syncOpencode([m], 7411), false);
  await fs.writeFile(file, "{ // nota\n}");
  await assert.rejects(syncOpencode([m], 7411));
  assert.equal(await fs.readFile(file, "utf8"), "{ // nota\n}");
  await fs.writeFile(path.join(dir, "opencode.jsonc"), "{}");
  await assert.rejects(syncOpencode([m], 7411), /jsonc/);
});

test("manifest dei backend: errori spiegati", () => {
  assert.throws(() => fromManifest({ id: "x", executable: "x", extensions: [".x"], args: ["{model}"] }, "x.json"), /\{port\}/);
  assert.throws(() => fromManifest({ id: "Bad Id" }, "x.json"), /"id"/);
});

test("ogni backend integrato avvia con le proprie opzioni predefinite", () => {
  for (const b of builtin) {
    const options = Object.fromEntries(b.options.map((o) => [o.key, o.default]));
    const l = b.launch({ binary: "/bin/x", port: 4321, options, model: { id: "id", name: "n", path: "/m/file", backend: b.id, kind: b.kind, options, sizeBytes: 1 } });
    const told = [...l.args, ...(l.config?.text.match(/[\w/]+/g) ?? [])]; // on the command line, or in the settings file
    assert.ok(told.includes("4321") && told.includes("/m/file"), b.id);
    assert.ok(!l.args.some((a) => a === "" || a.includes("undefined")), b.id);
  }
  // Kept minimal on purpose: context and KV in view, the rest under "Avanzate".
  const shown = (id: string) => builtin.find((b) => b.id === id)!.options.filter((o) => o.basic).map((o) => o.key);
  assert.deepEqual([shown("basalt"), shown("llama.cpp"), shown("strata")], [["context", "kv", "parallel"], ["context", "kv", "parallel"], ["parallel"]]);
  assert.deepEqual(splitArgs(`a "b c" 'd e' ""`), ["a", "b c", "d e", ""]);
});

test("richieste insieme: niente argomenti se non richieste, contesto intero per ognuna", () => {
  const args = (id: string, n?: number) => {
    const b = builtin.find((x) => x.id === id)!, options = { ...Object.fromEntries(b.options.map((o) => [o.key, o.default])), ...(n === undefined ? {} : { parallel: n }) };
    return b.launch({ binary: "/b", port: 1, options, model: { id: "i", name: "n", path: "/m", backend: id, kind: "text", options, sizeBytes: 1 } }).args.join(" ");
  };
  for (const id of ["basalt", "llama.cpp", "strata"]) assert.doesNotMatch(args(id), /parallel|max-running|unified/, id);
  assert.match(args("basalt", 4), /--max-running 4/);
  assert.match(args("llama.cpp", 4), /--parallel 4 --kv-unified/);
  assert.match(args("llama.cpp", 1), /--parallel 1(?! --kv-unified)/);
  assert.match(args("strata", 4), /--parallel 4/);
  const single = (id: string, a: string) => builtin.find((b) => b.id === id)!.single?.test(a) ?? false;
  assert.deepEqual([single("basalt", "glm5-next"), single("basalt", "ernie55"), single("basalt", "mistral5"), single("strata", "strata-ling32.exe"), single("strata", "strata")], [true, true, false, true, false]);
});

test("una richiesta durante l'avvio aspetta l'elenco dei modelli", async (t) => {
  const s = await studio(t, { a: {} });
  const q = new Quarry(s.home), server = createServer(q);
  t.after(async () => { server.closeAllConnections(); server.close(); await q.close(); });
  const early = fetch(`http://127.0.0.1:${await listen(server, 0)}/v1/models`).then((r) => r.json() as any);
  await q.start();
  assert.deepEqual((await early).data.map((m: any) => m.id), ["a"]);
});

test("misure: nessuna senza osservatori, sempre recenti per chi chiede", async (t) => {
  const s = await studio(t, { a: {} });
  const before = s.q.system;
  await sleep(3400);
  assert.equal(s.q.system, before, "nessuno guarda: niente da misurare");
  await fetch(`${s.base}/api/status`);
  assert.notEqual(s.q.system, before, "chi chiede riceve una lettura nuova");
  const abort = new AbortController(), stream = await fetch(`${s.base}/api/events`, { signal: abort.signal }), first = s.q.system;
  assert.equal(stream.status, 200);
  await until(() => s.q.system !== first, 4000);
  abort.abort();
  await until(() => s.q.watchers === 0);
});

test("immagini: la LoRA arriva al motore con il percorso completo", () => {
  const dir = path.resolve("loras"), lease = (o: object) => ({ model: { options: { steps: 8, cfg: 1, ...o } } }) as any;
  const extra = (o: object) => JSON.parse(/<sd_cpp_extra_args>(.*)<\/sd_cpp_extra_args>/.exec(JSON.parse(imageBody({ prompt: "x" }, lease(o))).prompt)![1]!);
  assert.equal(extra({ loraDir: dir, lora: "a.safetensors" }).lora[0].path, path.join(dir, "a.safetensors"));
  assert.equal(extra({ loraDir: dir, lora: "" }).lora, undefined);
});
