import "./italian.ts";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { llamacpp, loadEvent } from "../src/core/backends/llamacpp.ts";
import { isProfile, LoadTracker, type LoadProfile } from "../src/core/loading.ts";
import { eta, pill } from "../integrations/opencode/gui/format.ts";

/** Measured on a real load: 3.8 s of planning, then weights that slow down once VRAM is full. */
const REAL = [[4.0, 1], [4.2, 4], [5.2, 16], [6.4, 32], [7.6, 44], [8.8, 55], [10.0, 65], [11.3, 72], [12.7, 79], [13.9, 88], [15.1, 99]] as const;
const END = 15.9;

function measured(s: number): number {
  const i = REAL.findIndex(([t]) => t > s);
  if (i === 0) return 0;
  if (i < 0) return 0.99;
  const [t0, p0] = REAL[i - 1]!, [t1, p1] = REAL[i]!;
  return Math.floor(p0 + ((p1 - p0) * (s - t0)) / (t1 - t0)) / 100;
}

function replay(speed: number, past?: LoadProfile) {
  const t = new LoadTracker(0, past), errors: number[] = [];
  for (let ms = 0; ms < END * speed * 1000; ms += 100) {
    t.sample(ms, measured(ms / speed / 1000)); // Quarry asks several times a second; engines answer in whole percents
    if (ms % 1000 === 0) { const s = t.snapshot(ms); if (s.etaMs !== null) errors.push(Math.abs(ms + s.etaMs - END * speed * 1000) / 1000); }
  }
  return { profile: t.finish(END * speed * 1000), worst: Math.max(...errors), count: errors.length };
}

test("stima: precisa dal secondo caricamento, e si adatta se il disco è più lento", () => {
  const first = replay(1);
  assert.ok(isProfile(first.profile));
  assert.ok(first.count > 5 && first.worst < 6, `primo ${first.worst}`);
  assert.ok(replay(1, first.profile!).worst < 1, "stessa velocità");
  // Three times slower: wrong at the start, right once the real speed shows.
  const slow = new LoadTracker(0, first.profile!);
  for (let ms = 0; ms <= 8.8 * 3000; ms += 100) slow.sample(ms, measured(ms / 3000));
  const eta = slow.snapshot(8.8 * 3000).etaMs!;
  assert.ok(Math.abs(eta - (END - 8.8) * 3000) < 2500, String(eta));
});

test("stima: nessun numero senza dati, niente percentuali che tornano indietro", () => {
  const t = new LoadTracker(0);
  assert.deepEqual(t.snapshot(5000), { phase: "starting", progress: null, loadedGiB: null, elapsedMs: 5000, etaMs: null });
  t.sample(5000, 0); assert.equal(t.snapshot(5500).phase, "starting");
  t.sample(6000, 0.2, 3); t.sample(6100, 0.1); t.sample(6200, Number.NaN);
  const s = t.snapshot(6300);
  assert.deepEqual([s.phase, s.progress, s.loadedGiB, s.etaMs], ["weights", 0.2, 3, null]);
  t.sample(8000, 0.4);
  const before = t.snapshot(8000).etaMs!;
  assert.ok(t.snapshot(20_000).etaMs === null || t.snapshot(20_000).etaMs! > before, "uno stallo allunga la stima");
  t.sample(21_000, 1);
  assert.deepEqual([t.snapshot(21_500).phase, t.snapshot(21_500).etaMs], ["finishing", null]);
  const c = new LoadTracker(0); c.sample(1, 0.99); c.sample(2, 0.995);
  assert.deepEqual([c.snapshot(3).phase, c.snapshot(3).progress], ["finishing", 0.995], "la percentuale resta quella del motore");
  // An engine that never reports progress: no percentage, but next time the total is known.
  const quiet = new LoadTracker(0, new LoadTracker(0).finish(30_000)).snapshot(10_000);
  assert.deepEqual([quiet.progress, quiet.etaMs], [null, 20_000]);
  assert.equal(isProfile({ startMs: 1, weightsMs: 1, finishMs: 1, curve: [1] }), false);
});

test("llama.cpp: avanzamento dagli eventi", () => {
  const e = (current: string, value: number) => `data: ${JSON.stringify({ event: "model_status", data: { status: "loading", progress: { stages: ["text_model", "mmproj_model"], current, value } } })}`;
  assert.equal(loadEvent(e("text_model", 0.7).replace("model_status", "status_change")), 0.7);
  assert.deepEqual([loadEvent(e("text_model", 0.5)), loadEvent(e("mmproj_model", 0.1)), loadEvent("data: rotto"), loadEvent(": ping"), loadEvent('data: {"event":"model_status","data":{"status":"loaded"}}')], [0.5, 1, null, null, null]);
});

test("plugin: percentuale e tempo rimanente nella pillola", () => {
  const s: any = { status: "loading", progress: 0.449, load: { phase: "weights", progress: 0.449, etaMs: 8200 }, metrics: {}, system: { gpus: [] } };
  assert.equal(pill(s, (k) => k), "loading 44% · ~8 s");
  assert.equal(eta({ ...s, load: { ...s.load, etaMs: 125_000 } }), "2 min 5 s");
  assert.equal(pill({ ...s, progress: null, load: null }, (k) => k), "loading");
});

test("llama.cpp: segue il flusso anche spezzato e si ferma a comando", async () => {
  const line = (value: number) => `data: ${JSON.stringify({ event: "status_change", data: { status: "loading", progress: { stages: ["text_model"], current: "text_model", value } } })}\n\n`;
  const server = createServer((_, res) => {
    res.writeHead(200, { "content-type": "text/event-stream" });
    const text = line(0.25) + line(0.5) + line(1);
    res.write(text.slice(0, 40));
    setTimeout(() => res.write(text.slice(40)), 30);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const abort = new AbortController(), seen: number[] = [];
  const done = llamacpp.watchLoad!(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, abort.signal, (p) => { seen.push(p); if (p === 1) abort.abort(); });
  await done.catch(() => {});
  server.closeAllConnections(); server.close();
  assert.deepEqual(seen, [0.25, 0.5, 1]);
});
