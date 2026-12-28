import "./italian.ts";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { promises as fs } from "node:fs";
import net from "node:net";
import path from "node:path";
import { test } from "node:test";
import { reapOrphan } from "../src/core/process.ts";
import { Quarry } from "../src/core/quarry.ts";
import { createServer, listen } from "../src/core/server.ts";
import { alive, studio, tempHome, until } from "./helpers.ts";

test("il primo messaggio carica il modello scelto e scarica il precedente", async (t) => {
  const s = await studio(t, { a: {}, b: {} });
  assert.equal((await s.chat("a")).json.from, "a");
  const pid = s.q.engine.pid!;
  assert.equal((await s.chat("b")).json.from, "b");
  assert.equal(alive(pid), false);
  assert.equal(s.q.engine.state.model, "b");
});

test("il cambio aspetta le risposte in corso", async (t) => {
  const s = await studio(t, { a: { replyMs: 400 }, b: {} });
  await s.call("/api/load", { model: "a" });
  const order: string[] = [];
  const first = s.chat("a").then((r) => { order.push(r.json.from); });
  await until(() => s.q.engine.state.inFlight === 1);
  const second = s.chat("b").then((r) => { order.push(r.json.from); });
  await Promise.all([first, second]);
  assert.deepEqual(order, ["a", "b"]);
});

test("richieste insieme per due modelli: tutte servite, un motore alla volta", async (t) => {
  const s = await studio(t, { a: { replyMs: 20 }, b: { replyMs: 20 } });
  const ids = ["a", "b", "a", "b", "a"];
  const out = await Promise.all(ids.map((m) => s.chat(m)));
  assert.deepEqual(out.map((r) => r.json.from), ids);
  assert.equal(s.q.engine.state.inFlight, 0);
});

test("modello sconosciuto, sparito o backend mancante non toccano quello carico", async (t) => {
  const s = await studio(t, { a: {}, b: {} });
  await s.chat("a");
  const pid = s.q.engine.pid;
  assert.equal((await s.chat("zzz")).status, 404);
  await fs.rm(path.join(s.dir, "b.fake"));
  const gone = await s.chat("b");
  assert.equal(gone.status, 422);
  assert.match(gone.json.error.message, /non trovato/);
  const gguf = path.join(s.dir, "x.gguf");
  await fs.writeFile(gguf, "GGUFx");
  assert.equal((await s.call("/api/models", { path: gguf })).status, 400);
  await s.q.store.update((c) => { c.backends.fake = { path: "/inesistente" }; });
  await fs.writeFile(path.join(s.dir, "b.fake"), "{}");
  assert.equal((await s.chat("b")).status, 424);
  assert.equal(s.q.engine.pid, pid);
  assert.equal((await s.chat("a")).json.from, "a");
});

test("errore di caricamento riportato con le parole del motore, poi si riparte", async (t) => {
  const s = await studio(t, { bad: { crashOnLoad: true }, a: {} });
  const r = await s.chat("bad");
  assert.equal(r.status, 503);
  assert.match(r.json.error.message, /out of memory/);
  assert.equal(s.q.engine.state.status, "error");
  assert.equal((await s.chat("a")).status, 200);
});

test("il motore muore durante la risposta: errore chiaro e ricarica alla richiesta dopo", async (t) => {
  const s = await studio(t, { a: { crashOnReply: true } });
  const r = await s.chat("a");
  assert.equal(r.status, 502);
  await until(() => s.q.engine.state.status === "error");
  assert.match(s.q.engine.state.error!, /codice 3/);
  const st = await s.chat("a", { stream: true });
  assert.equal(st.status, 200);
  assert.match(st.text, /"server_error"/);
  await until(() => s.q.engine.state.inFlight === 0);
  await until(() => s.q.engine.state.status === "error"); // the connection drops a moment before the process is gone
  await fs.writeFile(path.join(s.dir, "a.fake"), "{}");
  const back = await s.chat("a");
  assert.equal(back.json.from, "a", back.text);
});

test("client che se ne va: la coda e il motore si liberano", async (t) => {
  const s = await studio(t, { a: { replyMs: 3000 }, slow: { loadMs: 600 } });
  await s.call("/api/load", { model: "a" });
  const leave = (model: string, ms: number) => fetch(`${s.base}/v1/chat/completions`, { method: "POST", body: JSON.stringify({ model }), signal: AbortSignal.timeout(ms) }).catch(() => null);
  await leave("a", 100);
  await until(() => s.q.engine.state.inFlight === 0, 1000);
  await leave("slow", 100);
  await until(() => s.q.engine.state.waiting === 0, 1000);
  assert.equal((await s.chat("slow")).json.from, "slow");
});

test("streaming durante un caricamento lungo: commenti, poi la risposta o l'errore", async (t) => {
  const s = await studio(t, { slow: { loadMs: 500, chunks: 3 }, refuse: { loadMs: 300, refuse: true } }, { waitNoticeMs: 50 });
  const r = await s.chat("slow", { stream: true });
  assert.match(r.text, /^: loading\n\n/);
  assert.equal(r.text.match(/"from":"slow"/g)?.length, 3);
  assert.match(r.text, /\[DONE\]/);
  assert.match((await s.chat("refuse", { stream: true })).text, /contesto superato/);
  assert.match((await s.chat("zzz", { stream: true })).json.error.message, /sconosciuto/);
});

test("scaricare: rifiutato durante una risposta, possibile forzando, annulla un caricamento", async (t) => {
  const s = await studio(t, { a: { replyMs: 1500 }, slow: { loadMs: 8000 } });
  await s.call("/api/load", { model: "a" });
  const reply = s.chat("a");
  await until(() => s.q.engine.state.inFlight === 1);
  assert.equal((await s.call("/api/unload", {})).status, 409);
  assert.equal((await s.call("/api/unload", { force: true })).status, 200);
  assert.equal((await reply).status, 502);
  const load = s.call("/api/load", { model: "slow" });
  await until(() => s.q.engine.state.status === "loading" && s.q.engine.pid);
  assert.equal((await s.call("/api/unload", {})).status, 200);
  assert.equal((await load).status, 503);
  assert.equal(s.q.engine.state.status, "idle");
});

test("chiusura con un modello carico: nessun processo resta, nemmeno i figli o chi ignora SIGTERM", async (t) => {
  const s = await studio(t, { a: { ignoreTerm: true, child: true } });
  await s.chat("a");
  const child = Number(s.q.engine.logs.map((l) => /^child (\d+)/.exec(l)?.[1]).find(Boolean));
  const pid = s.q.engine.pid!;
  assert.ok(alive(child));
  await s.q.close();
  await until(() => !alive(pid) && !alive(child));
  assert.equal((await s.chat("a")).status, 503);
});

test("un motore orfano viene chiuso solo se è davvero il nostro", { skip: process.platform === "win32" }, async (t) => {
  const file = path.join(await tempHome(t), "engine.json");
  const p = spawn(process.execPath, ["-e", "setInterval(()=>{},1e3)", "--", "45678"], { detached: true, stdio: "ignore" });
  t.after(() => p.kill("SIGKILL"));
  await fs.writeFile(file, JSON.stringify({ pid: p.pid, port: 11111 }));
  assert.equal(await reapOrphan(file), false);
  assert.ok(alive(p.pid!));
  await fs.writeFile(file, JSON.stringify({ pid: p.pid, port: 45678 }));
  assert.equal(await reapOrphan(file), true);
  // One that reads its port from a file is known by that file.
  const conf = path.join(path.dirname(file), "engine-config.json"), q = spawn(process.execPath, ["-e", "setInterval(()=>{},1e3)", "--", conf], { detached: true, stdio: "ignore" });
  t.after(() => q.kill("SIGKILL"));
  await fs.writeFile(file, JSON.stringify({ pid: q.pid, port: 45679, config: conf }));
  assert.equal(await reapOrphan(file), true);
});

test("porta occupata: messaggio chiaro", async (t) => {
  const busy = net.createServer().listen(0, "127.0.0.1");
  t.after(() => busy.close());
  await until(() => busy.address());
  await assert.rejects(listen(createServer(new Quarry(await tempHome(t))), (busy.address() as net.AddressInfo).port), /già usata/);
});

test("memoria insufficiente: rifiuto, o avviso se il motore usa il disco", async (t) => {
  for (const overflowsToDisk of [false, true]) {
    const s = await studio(t, { huge: {} }, { overflowsToDisk });
    await fs.truncate(path.join(s.dir, "huge.fake"), 0);
    await fs.writeFile(path.join(s.dir, "huge.fake"), "{}" + " ".repeat(10));
    const m = s.q.models[0]!, prep = await (s.q as any).prepare(m.id);
    prep.model.sizeBytes = 2 ** 50;
    const check = (s.q as any).checkMemory(prep);
    if (overflowsToDisk) assert.match(await check, /letta dal disco/); else await assert.rejects(check, /Memoria insufficiente/);
  }
});

test("scaricamento dopo inattività", async (t) => {
  const s = await studio(t, { a: {} });
  await s.q.store.update((c) => { c.idleMinutes = 0.0005; });
  await s.chat("a");
  await until(() => s.q.engine.state.status === "idle", 6000);
});
