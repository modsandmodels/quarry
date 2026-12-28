import "./italian.ts";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { readWav, seconds, stretch, writeWav } from "../src/core/wav.ts";
import { skipped } from "../src/core/speech.ts";
import { SAMPLE, spoken } from "../src/core/voices.ts";
import { audioGguf, studio, until } from "./helpers.ts";

const skip = process.platform === "win32"; // the stand-in is a script, which Windows cannot start directly
export async function voices(t: TestContext, how: object = {}, aligner = true, family = "ming3_tts") {
  const s = await studio(t, { testo: {} }), bin = path.join(s.home, "audio"), dir = path.join(s.home, "voci");
  await fs.mkdir(bin); await fs.mkdir(dir);
  await fs.writeFile(path.join(bin, "audiocpp_server"), `#!/bin/sh\nexec "${process.execPath}" "${path.join(import.meta.dirname, "fake-audio.mjs")}" "$@"\n`, { mode: 0o755 });
  await fs.writeFile(path.join(dir, "ming.gguf"), audioGguf(family));
  await fs.writeFile(path.join(dir, "ming.gguf.how"), JSON.stringify(how));
  await fs.writeFile(path.join(dir, "altro.gguf"), audioGguf("kokoro_tts"));
  if (aligner) await fs.writeFile(path.join(dir, "forced-aligner.gguf"), audioGguf("qwen3_forced_aligner"));
  s.q.sounds.dir = path.join(s.home, "suoni");
  await s.call("/api/settings", { backends: { "audio.cpp": bin }, modelDirs: [dir] }, "PATCH");
  const speak = (extra: object = {}) => s.call("/api/speak", { text: "one two three", ...extra }), requests = () => s.q.engine.logs.filter((l) => l.includes("request {")).map((l) => JSON.parse(l.slice(l.indexOf("{"))));
  return { ...s, speak, requests };
}
const tone = (hz: number, s: number, rate = 44100) => ({ rate, channels: 1, samples: Int16Array.from({ length: Math.round(rate * s) }, (_, i) => 9000 * Math.sin((2 * Math.PI * hz * i) / rate)) });
/** Pitch by counting upward crossings. */
const pitch = (x: { rate: number; samples: Int16Array }) => { let n = 0; for (let i = 1; i < x.samples.length; i++) if (x.samples[i - 1]! < 0 && x.samples[i]! >= 0) n++; return n / (x.samples.length / x.rate); };

test("velocità: cambia la durata, non il tono né il volume", () => {
  const x = tone(180, 2);
  assert.equal(stretch(x, 1), x);
  for (const k of [0.8, 1.05, 1.1, 1.5]) {
    const y = stretch(x, k), loud = Math.sqrt(y.samples.reduce((a, v) => a + v * v, 0) / y.samples.length);
    assert.ok(Math.abs(seconds(y) - 2 / k) < 0.01, `durata a ${k}`);
    assert.ok(Math.abs(pitch(y) - 180) < 4, `tono a ${k}: ${pitch(y)}`);
    assert.ok(Math.abs(loud / (9000 / Math.SQRT2) - 1) < 0.05, `volume a ${k}: ${loud}`);
  }
  assert.deepEqual(readWav(writeWav(x)), x);
  for (const bad of ["", "RIFF", "<html>"]) assert.throws(() => readWav(Buffer.from(bad)), /WAV/);
  assert.throws(() => readWav(writeWav(x).subarray(0, 44)), /WAV/);
});

test("parole saltate: una fila schiacciata si nota, qualche parola breve no", () => {
  const w = (...d: number[]) => { let at = 0; return d.map((x, i) => ({ word: `p${i}`, start: at, end: (at += x) })); };
  assert.equal(skipped(w(0.4, 0.08, 0.08, 0.08, 0.3, 0.08, 0.08)), null);
  assert.equal(skipped(w(0.4, 0.08, 0.08, 0.01, 0, 0.08, 0.3)), "p1 p2 p3 p4 p5");
  assert.equal(skipped(w(0.06, 0.06, 0.06, 0.06, 0.06, 0.06), 1.6), null); // quick because it was asked to be
});

test("voce: si riconosce da sola, i file audio che Quarry non sa usare restano fuori", async (t) => {
  const s = await voices(t), m = (await s.call("/api/state")).json.models;
  assert.deepEqual(m.map((x: any) => [x.id, x.kind, x.backend]), [["ming", "speech", "audio.cpp"], ["testo", "text", "fake"]]);
  assert.ok(m[0].speech.languages.includes("en") && !m[0].speech.languages.includes("it"));
  const { id } = (await s.call("/api/models", { path: path.join(s.home, "voci", "altro.gguf") })).json;
  assert.match(s.q.models.find((x) => x.id === id)!.problem!, /kokoro_tts/);
});

test("voce: versioni con semi in fila, tempi delle parole, dettagli accanto, ascolto a pezzi", { skip }, async (t) => {
  const s = await voices(t), r = await s.speak({ voice: "narrator", seed: 5, speed: 1.1, takes: 2 });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual([r.json.names.length, r.json.error, r.json.note], [2, null, null]);
  // The voices that come with Quarry are recordings too, the same for every model.
  const given = s.q.voices.included.find((v) => v.id === "narrator")!;
  assert.deepEqual(s.requests().map((x) => [x.seed, x.input, x.voice_ref, x.reference_text]), [5, 6].map((n) => [n, "one two three", given.file, SAMPLE]));
  assert.equal(readWav(Buffer.from(await (await fetch(`${s.base}/api/voices/narrator`)).arrayBuffer())).rate, 44100);
  assert.match(s.q.engine.logs.join("\n"), /models voice,words cache false/);
  const items = (await s.call("/api/sounds")).json.items;
  assert.deepEqual(items.map((i: any) => i.info.seed).sort(), [5, 6]);
  assert.deepEqual(items[0].info.words[2], { word: "three", start: 0.606, end: 0.909 }); // timed before the speed changed
  assert.ok(Math.abs(items[0].info.duration_s - 1 / 1.1) < 0.02);
  assert.equal(await fs.stat(r.json.files[0]).then((f) => f.isFile()), true);
  const url = `${s.base}/api/sounds/${items[0].name}`, all = Buffer.from(await (await fetch(url)).arrayBuffer()), part = await fetch(url, { headers: { range: "bytes=4-7" } });
  assert.deepEqual([part.status, part.headers.get("content-range"), Buffer.from(await part.arrayBuffer())], [206, `bytes 4-7/${all.length}`, all.subarray(4, 8)]);
  assert.equal((await fetch(url, { headers: { range: `bytes=${all.length}-` } })).status, 416);
  assert.equal((await s.call("/api/sounds/..%2F..%2Fconfig.json")).status, 404);
  assert.equal((await s.call("/api/sounds/delete", { names: [items[0].name] })).json.deleted, 1);
  assert.equal((await s.call("/api/sounds")).json.items.length, 1);
});

test("voce creata da una descrizione: stesso seme all'anteprima e al salvataggio, poi riusata sempre uguale", { skip }, async (t) => {
  const s = await voices(t), description = "A calm man with a dry voice.";
  const heard = await fetch(`${s.base}/api/voices/preview`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ description }) }), seed = Number(heard.headers.get("x-seed")), wav = Buffer.from(await heard.arrayBuffer());
  assert.deepEqual((await s.call("/api/state")).json.voices, []);
  const v = (await s.call("/api/voices", { name: "Direttore è", description, seed })).json;
  assert.equal(v.id, "direttore-e");
  assert.deepEqual(Buffer.from(await (await fetch(`${s.base}/api/voices/${v.id}`)).arrayBuffer()), wav);
  assert.equal((await s.call("/api/voices", { name: "direttore È", description })).status, 409);
  await s.speak(); // with no voice given, the user's own comes first
  assert.deepEqual([s.requests().at(-1).voice_ref, s.requests().at(-1).reference_text], [s.q.voices.file(v.id), v.text]);
  await s.q.voices.load(); // as after a restart
  assert.equal(s.q.voices.list[0]!.name, "Direttore è");
  assert.equal((await s.call("/api/voices/..%2Fconfig", {}, "DELETE")).status, 404);
  assert.equal((await s.call(`/api/voices/${v.id}`, {}, "DELETE")).status, 200);
  assert.deepEqual(await fs.readdir(path.join(s.home, "voices")), []);
});

test("indicazioni di recitazione: mai lette, il resto del testo non cambia", () => {
  assert.equal(spoken("[nervous] Who is there?\n[whispering, slow] <whisper>Nobody.</whisper> 3 < 5"), "Who is there?\n Nobody. 3 < 5");
  assert.equal(spoken("[only this]"), "");
});

test("voce che recita: indicazioni solo a chi le capisce, stesso ritmo con ogni modello", { skip }, async (t) => {
  const s = await voices(t, {}, true, "fish_drama3"), text = "[nervous] one two [whispering] three", m = (await s.call("/api/state")).json.models[0];
  assert.deepEqual([m.speech.cues, m.speech.languages.includes("it")], [true, true]);
  assert.deepEqual(m.speech.builtin.map((v: any) => v.name), ["Presentatrice di quiz", "Narratore", "Naturalista", "Narratrice"]);
  const v = (await s.call("/api/voices", { name: "Ospite", description: "A calm [dry] man.", seed: 3 })).json;
  assert.deepEqual([s.requests()[0].input, s.requests()[0].options], [`[A calm dry man.] ${SAMPLE}`, undefined]);
  for (const [speed, long] of [[1, 1], [1.25, 1], [2, 1 / 1.6]] as const) {
    const r = await s.speak({ text, speed, seed: 5 }), info = (await s.call("/api/sounds")).json.items.find((i: any) => r.json.names.includes(i.name)).info, q = s.requests().at(-1);
    assert.deepEqual([r.json.error, q.input, q.options], [null, text, { text_chunk_size: 400, max_tokens: 1536 }]);
    assert.ok(Math.abs(q.ref_s - 1 / 1.18 / Math.min(2, 1.6 * speed)) < 0.02, `voce a ${speed}: ${q.ref_s}`); // the recording is what gets faster
    assert.ok(Math.abs(info.duration_s - long) < 0.02, `durata a ${speed}: ${info.duration_s}`);
    assert.deepEqual(info.words.map((w: any) => w.word), ["one", "two", "three"]);
    assert.ok(Math.abs(info.words[2].end - long) < 0.02);
  }
  assert.deepEqual(await fs.readdir(path.join(s.home, "voices", "pace")), []); // nothing left behind
  const ming = await voices(t);
  await ming.speak({ text });
  assert.equal(ming.requests().at(-1).input, "one two three");
  assert.equal((await ming.speak({ text: "[laughing]" })).status, 400);
  assert.ok(v.id);
});

test("voce: richieste sbagliate, motore che fallisce o muore, senza allineatore", { skip }, async (t) => {
  const s = await voices(t);
  for (const bad of [{ text: " " }, { text: "a".repeat(5001) }, { voice: "nessuna" }, { language: "it" }, { speed: 3 }, { speed: "1" }, { takes: 0 }, { takes: 9 }, { seed: -1 }, { seed: 1.5 }, { model: "testo" }, { model: "x" }, { dir: "/non/esiste" }])
    assert.ok([400, 404].includes((await s.speak(bad)).status), JSON.stringify(bad));
  assert.equal(s.q.engine.state.status, "idle"); // refused before anything starts
  for (const [how, why] of [[{ fail: 1 }, /testo non valido/], [{ garbage: 1 }, /WAV/], [{ die: 1 }, /si è chiuso/]] as const) {
    const r = (await (await voices(t, how)).speak()).json;
    assert.match(r.error, why); assert.deepEqual(r.names, []);
  }
  const w = await voices(t, { noWords: 1 }), r = (await w.speak()).json; // the recording counts more than its timing
  assert.equal(r.names.length, 1); assert.match(r.note, /tempi delle parole.*lingua/);
  const n = await voices(t, {}, false);
  await n.speak();
  assert.equal((await n.call("/api/sounds")).json.items[0].info.words, undefined);
});

test("voce: una alla volta, annullare butta la versione in corso, OpenAI restituisce il WAV senza tenerlo", { skip }, async (t) => {
  const s = await voices(t, { ms: 250 }), first = s.speak({ takes: 8 });
  await until(() => s.q.speaker.current);
  assert.equal((await s.speak()).status, 409);
  await until(() => s.q.speaker.version === 1);
  await s.call("/api/speak/cancel", {});
  const r = (await first).json;
  assert.deepEqual([r.names.length, r.error, s.q.speaker.current, s.q.engine.state.inFlight], [1, null, null, 0]);
  const o = await fetch(`${s.base}/v1/audio/speech`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model: "ming", input: "ciao", voice: "storyteller" }) });
  assert.equal(o.headers.get("content-type"), "audio/wav");
  assert.equal(readWav(Buffer.from(await o.arrayBuffer())).rate, 44100);
  assert.equal((await s.call("/v1/audio/speech", { input: "x", response_format: "mp3" })).status, 400);
  assert.equal((await s.call("/api/sounds")).json.items.length, 1);
});

test("voce annullata mentre aspetta: il modello che sta rispondendo resta carico", { skip }, async (t) => {
  const s = await voices(t);
  await fs.writeFile(path.join(s.dir, "testo.fake"), JSON.stringify({ replyMs: 600 }));
  await s.call("/api/load", { model: "testo" });
  const pid = s.q.engine.pid, reply = s.chat("testo");
  await until(() => s.q.engine.state.inFlight === 1);
  const spoken = s.speak({ voice: "narrator" });
  await until(() => s.q.engine.state.waiting === 1);
  await s.call("/api/speak/cancel", {});
  assert.deepEqual([(await spoken).json.error, (await reply).status], [null, 200]);
  await s.q.speaker.close();
  assert.deepEqual([s.q.engine.pid, s.q.engine.state.model], [pid, "testo"]);
});

test("voci create insieme o col nome di una inclusa: ognuna tiene la sua registrazione", async (t) => {
  const s = await studio(t, {}), wav = (n: number) => writeWav(tone(100 * n, 0.1)), v = { description: "x", text: SAMPLE, seed: 1, language: "en", model: "m" };
  const made = await Promise.all([1, 2, 3].map((n) => s.q.voices.add(wav(n), { ...v, name: ["Tè", "Te", "Narrator"][n - 1]! })));
  assert.deepEqual(made.map((x) => x.id).sort(), ["narrator-2", "te", "te-2"]);
  for (const [i, x] of made.entries()) assert.deepEqual(await fs.readFile(s.q.voices.file(x.id)), wav(i + 1));
  await fs.mkdir(s.q.voices.pace, { recursive: true }); await fs.writeFile(path.join(s.q.voices.pace, "x.wav"), "x");
  await s.q.voices.sweep();
  assert.equal(await fs.access(s.q.voices.pace).then(() => true, () => false), false);
});
