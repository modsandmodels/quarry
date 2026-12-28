import "./italian.ts";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import path from "node:path";
import { deflateSync } from "node:zlib";
import { test, type TestContext } from "node:test";
import { DrawClock, expected, totalMs } from "../src/core/draw-clock.ts";
import { Gallery } from "../src/core/gallery.ts";
import { studio, tempHome, until } from "./helpers.ts";

const skip = process.platform === "win32"; // the stand-in is a script, which Windows cannot start directly
async function images(t: TestContext, how: object = {}) {
  const s = await studio(t, {}), bin = path.join(s.home, "sd"), file = path.join(s.dir, "pic.safetensors");
  await fs.mkdir(bin);
  await fs.writeFile(path.join(bin, "sd-server"), `#!/bin/sh\nexec "${process.execPath}" "${path.join(import.meta.dirname, "fake-sd.mjs")}" "$@"\n`, { mode: 0o755 });
  await fs.writeFile(file, JSON.stringify(how));
  await s.call("/api/settings", { backends: { "stable-diffusion.cpp": bin } }, "PATCH");
  const { id } = (await s.call("/api/models", { path: file })).json;
  await s.call(`/api/models/${id}`, { options: { steps: 4, cfg: 1 } }, "PATCH");
  s.q.gallery.dir = path.join(s.home, "pictures");
  const draw = (extra: object = {}) => s.call("/api/draw", { model: id, prompt: "una mela", size: "512x768", ...extra });
  const done = () => until(() => s.q.studio.current === null, 8000);
  return { ...s, id, draw, done };
}

/** Times measured on a real 1024x1024 picture: 1.5 s to the first step, 0.8 s a step, 2.7 s to finish. */
function play(clock: DrawClock, k = 1) {
  const seen: { at: number; eta: number | null; p: number | null }[] = [], end = 9820 * k;
  clock.begin(0);
  for (let ms = 0; ms < end; ms += 100) {
    const t = ms / k;
    if (t >= 1510 && t < 7150) clock.stage(ms, "sampling", Math.min(8, 1 + Math.floor((t - 1510) / 800)), 8);
    else if (t >= 7150) clock.stage(ms, t < 9670 ? "tiling" : "encoding", t < 9670 ? Math.floor((t - 7150) / 52) : 0, t < 9670 ? 49 : 1);
    if (ms % 1000 === 0) { const s = clock.snapshot(ms); seen.push({ at: ms, eta: s.etaMs, p: s.progress }); }
  }
  return { seen, worst: Math.max(...seen.map((s) => (s.eta === null ? 0 : Math.abs(s.at + s.eta - end)))), profile: clock.finish(end)! };
}

test("ETA delle immagini: assente senza dati, precisa dalla seconda, adattata se la scheda è più lenta", () => {
  const first = play(new DrawClock(0, 8, 1 << 20));
  assert.ok(first.seen.slice(0, 7).every((s) => s.eta === null));
  const second = play(new DrawClock(0, 8, 1 << 20, first.profile));
  assert.ok(second.worst < 300, String(second.worst));
  assert.ok(second.seen.every((s, i) => i === 0 || s.p! >= second.seen[i - 1]!.p!));
  // Twice as slow as last time: seen from the third step on.
  const slow = play(new DrawClock(0, 8, 1 << 20, first.profile), 2).seen.find((s) => s.at === 9000)!;
  assert.ok(Math.abs(slow.at + slow.eta! - 19_640) < 3500, String(slow.eta));
});

test("generazione: salvata con i suoi dati, seguita passo per passo", { skip }, async (t) => {
  const s = await images(t), phases = new Set<string>();
  const off = s.q.onChange(() => { if (s.q.studio.current) phases.add(s.q.studio.current.phase); });
  assert.equal((await s.draw()).status, 200);
  assert.equal((await s.draw()).status, 409);
  await s.done(); off();
  assert.deepEqual([...phases].slice(-3), ["preparing", "sampling", "finishing"]);
  const { items } = (await s.call("/api/pictures")).json, [p] = items;
  assert.equal(items.length, 1);
  assert.deepEqual([p.info.prompt, p.info.width, p.info.height, p.info.steps, p.info.model], ["una mela", 512, 768, 4, s.id]);
  assert.ok(Number.isInteger(p.info.seed) && p.info.seed >= 0);
  assert.deepEqual((await s.call("/api/state")).json.drawn, { id: 1, names: [p.name], error: null, note: null });
  const file = await fetch(`${s.base}/api/pictures/${encodeURIComponent(p.name)}`);
  assert.deepEqual([file.headers.get("content-type"), (await file.arrayBuffer()).byteLength], ["image/png", p.bytes]);
  await s.draw({ seed: 5 }); // now there is something to base an estimate on
  await until(() => s.q.studio.current?.phase === "sampling");
  assert.notEqual(s.q.studio.current!.etaMs, null);
  await s.done();
  assert.equal((await s.call("/api/pictures")).json.items[0].info.seed, 5);
});

test("generazione annullata, fallita o interrotta: niente file, motivo chiaro, si riparte", { skip }, async (t) => {
  const s = await images(t, { stepMs: 200 });
  await s.draw();
  await until(() => s.q.studio.current?.phase === "sampling");
  await s.call("/api/draw/cancel", {});
  await s.done();
  assert.deepEqual([s.q.studio.last!.error, s.q.studio.last!.names, s.q.engine.state.inFlight], [null, [], 0]);
  for (const [how, why] of [[{ fail: true }, /memoria finita/], [{ die: true }, /si è chiuso/], [{ old: true }, /troppo vecchia/], [{ garbage: true }, /PNG/]] as const) {
    await s.call("/api/unload", { force: true });
    await fs.writeFile(path.join(s.dir, "pic.safetensors"), JSON.stringify(how));
    await s.draw(); await s.done();
    assert.match(s.q.studio.last!.error!, why);
  }
  assert.deepEqual((await s.call("/api/pictures")).json.items, []);
  await s.call("/api/unload", { force: true });
  await fs.writeFile(path.join(s.dir, "pic.safetensors"), "{}");
  await s.draw(); await s.done();
  assert.equal(s.q.studio.last!.names.length, 1);
  for (const bad of [{ prompt: " " }, { size: "10x10" }, { size: "1000x1001" }, { model: "zzz" }]) assert.ok((await s.draw(bad)).status >= 400);
});

test("chiudere Quarry durante una generazione non lascia il motore acceso", { skip }, async (t) => {
  const s = await images(t, { stepMs: 2000 });
  await s.draw();
  await until(() => s.q.studio.current?.phase === "preparing");
  const pid = s.q.engine.pid!;
  await s.q.close();
  assert.throws(() => process.kill(pid, 0));
  assert.equal(s.q.studio.current, null);
});

test("galleria: solo i propri file, eliminazione completa o nessuna", async (t) => {
  const home = await tempHome(t), g = new Gallery(path.join(home, "g")), png = Buffer.from("89504e470d0a1a0a", "hex");
  assert.deepEqual(await g.list(), []);
  const info = { prompt: "p", model: "m", model_name: "M", width: 1, height: 1, steps: 1, cfg: 1, seed: 7, elapsed_s: 1, created_at: "2026-12-24T10:00:00.000Z" };
  const a = await g.save(png, info), b = await g.save(png, info);
  assert.notEqual(a, b);
  await fs.writeFile(path.join(home, "fuori.png"), png);
  await fs.writeFile(path.join(g.dir, "nota.txt"), "");
  await fs.writeFile(path.join(g.dir, "altra.png"), png); await fs.writeFile(path.join(g.dir, "altra.png.json"), "rotto");
  await fs.mkdir(path.join(g.dir, "cartella.png"));
  if (process.platform !== "win32") await fs.symlink(path.join(home, "fuori.png"), path.join(g.dir, "link.png"));
  assert.deepEqual((await g.list()).map((p) => p.name).sort(), [a, b, "altra.png"].sort());
  for (const bad of ["../fuori.png", "..\\fuori.png", "/etc/x.png", "link.png", "cartella.png", ".png", "nota.txt", "x\0.png", 3, null]) await assert.rejects(g.file(bad), /non trovata/, String(bad));
  await assert.rejects(g.remove([a, "../fuori.png"]), /non trovata/);
  await g.file(a); // still there
  const binned: string[] = [];
  assert.equal(await g.remove([a, a]), 1);
  await assert.rejects(fs.stat(path.join(g.dir, `${a}.json`)));
  g.trash = async (f) => { binned.push(path.basename(f)); await fs.rm(f); };
  await g.remove([b]);
  assert.deepEqual(binned, [b, `${b}.json`]);
  await fs.stat(path.join(home, "fuori.png"));
});

test("stima prima di avviare: niente senza misure, poi secondo formato, passi e avvio", { skip }, async (t) => {
  const s = await images(t), ask = async (size = "512x768") => (await s.call(`/api/draw/estimate?model=${s.id}&size=${size}`)).json;
  assert.deepEqual(await ask(), { etaMs: null, exact: false, cold: true, size: "512x768" });
  await s.draw(); await s.done();
  const warm = await ask(), big = await ask("1024x1536");
  assert.deepEqual([warm.cold, warm.exact, big.exact], [false, false, false]); // so far only a cold start was measured
  assert.ok(warm.etaMs > 0 && big.etaMs > warm.etaMs);
  await s.draw(); await s.done();
  const exact = await ask();
  assert.equal(exact.exact, true);
  await s.call(`/api/models/${s.id}`, { options: { steps: 40 } }, "PATCH");
  assert.ok((await ask()).etaMs > exact.etaMs * 3);
  assert.equal((await s.call(`/api/draw/estimate?model=${s.id}&size=1x1`)).status, 400);
  assert.equal((await s.call("/api/draw/estimate?model=zzz&size=512x512")).status, 404);
});

test("stima su formati nuovi: due misure insegnano quanto cresce il costo", () => {
  const at = (pixels: number, stepMs: number) => ({ prepMs: 1000, stepMs, tailMs: 500, pixels });
  assert.equal(expected([], 100), undefined);
  assert.equal(expected([at(100, 10)], 400)!.stepMs, 40);
  assert.ok(Math.abs(expected([at(100, 10), at(200, 30)], 400)!.stepMs - 30 * 2 ** Math.log2(3)) < 1e-6);
  assert.equal(expected([at(100, 10), at(200, 90)], 400)!.stepMs, 360); // one odd measure cannot run away
  assert.equal(totalMs(at(100, 10), 6), 1550);
});

test("cartella delle immagini: fissa o una volta sola, senza perdere né toccare altro", { skip }, async (t) => {
  const s = await images(t), usual = s.q.gallery.dir, a = path.join(s.home, "a"), b = path.join(s.home, "b"), list = async () => (await s.call("/api/pictures")).json.items as { name: string; dir: string }[];
  await fs.mkdir(a); await fs.mkdir(b);
  const png = Buffer.from("89504e470d0a1a0a", "hex");
  await fs.writeFile(path.join(a, "vacanze.png"), png); await fs.writeFile(path.join(a, "altro.png"), png); await fs.writeFile(path.join(a, "altro.png.json"), "{}");
  for (const bad of ["relativa", path.join(s.home, "manca"), "", 5]) assert.equal((await s.draw({ dir: bad })).status, 400, String(bad));
  await s.draw({ dir: b }); await s.done();
  await s.draw(); await s.done();
  assert.deepEqual((await list()).map((p) => p.dir).sort(), [b, usual].sort()); // only that one
  assert.equal((await s.call("/api/settings", { pictures: { dir: a } }, "PATCH")).status, 200);
  await s.draw(); await s.done();
  assert.equal((await s.call("/api/state")).json.pictures.dir, a);
  const now = await list();
  assert.deepEqual(now.map((p) => p.dir).sort(), [a, b, usual].sort());
  assert.ok(!now.some((p) => ["vacanze.png", "altro.png"].includes(p.name))); // not made here
  for (const n of ["vacanze.png", "altro.png"]) assert.ok((await s.call("/api/pictures/delete", { names: [n] })).status >= 400);
  await fs.stat(path.join(a, "vacanze.png"));
  assert.equal((await s.call("/api/pictures/delete", { names: [now.find((p) => p.dir === a)!.name] })).json.deleted, 1);
  await fs.rm(a, { recursive: true }); // the disk is gone: the picture is kept in the usual folder, and the user is told
  await s.draw(); await s.done();
  const { drawn } = (await s.call("/api/state")).json;
  assert.match(drawn.note, /non trovata.*L'immagine è in/);
  assert.equal((await list()).find((p) => p.name === drawn.names[0])!.dir, usual);
  assert.equal((await s.call("/api/settings", { pictures: { dir: null } }, "PATCH")).json.pictures.dir, usual);
  assert.ok((await list()).some((p) => p.dir === b));
  for (const bad of [{ dir: a }, {}, null, "x"]) assert.equal((await s.call("/api/settings", { pictures: bad }, "PATCH")).status, 400);
});

test("modifica: versioni collegate all'originale, immagine inviata al motore, originale intatto", { skip }, async (t) => {
  const s = await images(t), items = async () => (await s.call("/api/pictures")).json.items, sent = () => s.q.engine.logs.filter((l) => l.includes("request {")).map((l) => JSON.parse(l.slice(l.indexOf("{"))));
  await s.draw(); await s.done();
  const [first] = await items(), bytes = await fs.readFile(path.join(s.q.gallery.dir, first.name));
  const edit = (name: unknown, prompt = "make it night", extra = {}) => s.call("/api/draw", { model: s.id, prompt, edit: name, ...extra });
  assert.equal((await edit(first.name)).status, 400); // this model only draws
  assert.equal((await s.call(`/api/draw/estimate?model=${s.id}&edit=${first.name}`)).status, 400);
  s.q.models.find((m) => m.id === s.id)!.sizes!.edit = 1;
  for (const bad of ["../x.png", "manca.png", 3, {}]) assert.equal((await edit(bad)).status, 404, String(bad));
  const e = (await s.call(`/api/draw/estimate?model=${s.id}&edit=${first.name}`)).json;
  assert.deepEqual([e.etaMs, e.size], [null, "832x1248"]); // drawing says nothing about editing; tiny pictures grow
  assert.equal((await edit(first.name)).status, 200);
  assert.equal(s.q.studio.current!.from, first.name);
  await s.done();
  const [second] = await items();
  assert.deepEqual([second.info.prompt, second.info.edited_from, second.info.original, second.info.width, second.info.height], ["make it night", first.name, first.name, 832, 1248]);
  assert.deepEqual(sent().at(-1).ref_images, [bytes.toString("base64")]);
  assert.equal(sent()[0].ref_images, undefined);
  assert.equal((await edit(second.name, "add snow", { size: "512x512" })).status, 200); await s.done();
  const [third] = await items();
  assert.deepEqual([third.info.edited_from, third.info.original, third.info.width], [second.name, first.name, 512]);
  assert.deepEqual(await fs.readFile(path.join(s.q.gallery.dir, first.name)), bytes);
  assert.notEqual((await s.call(`/api/draw/estimate?model=${s.id}&edit=${first.name}`)).json.etaMs, null);
  const measured = Object.keys(JSON.parse(await fs.readFile(path.join(s.home, "drawings.json"), "utf8"))).filter((k) => k.includes("|edit|")).map((k) => Number(k.split("|").at(-1)));
  assert.ok(measured.includes(832 * 1248 + 1024 * 1536), String(measured)); // the picture that is read counts too
  // A smaller copy for the model, on request: less to read, and the result still as large as the picture.
  const big = Buffer.from("89504e470d0a1a0a0000000d49484452000008000000060008020000000000000000", "hex"), px = deflateSync(Buffer.alloc((2048 * 3 + 1) * 1536, 0)), head = Buffer.alloc(8);
  head.writeUInt32BE(px.length); head.write("IDAT", 4);
  await fs.writeFile(path.join(s.q.gallery.dir, "grande.png"), Buffer.concat([big.subarray(0, 33), head, px, Buffer.alloc(4)]));
  const took = async (fast: boolean) => { assert.equal((await edit("grande.png", "x", { fast })).status, 200); await s.done(); const b = Buffer.from(sent().at(-1).ref_images[0], "base64"), [top] = await items(); return [b.readUInt32BE(16), b.readUInt32BE(20), top.info.width, top.info.height, top.info.fast]; };
  assert.deepEqual(await took(true), [1365, 1024, 2048, 1536, true]);
  assert.deepEqual(await took(false), [2048, 1536, 2048, 1536, undefined]);
  // Without the first one the others stay together.
  await s.call("/api/pictures/delete", { names: [first.name] });
  await edit(third.name, "x"); await s.done();
  assert.equal((await items())[0].info.original, first.name);
});

test("immagine da fuori: solo PNG interi, pronta da modificare", async (t) => {
  const s = await studio(t, {}), png = Buffer.alloc(40);
  s.q.gallery.dir = path.join(s.home, "pictures");
  Buffer.from("89504e470d0a1a0a", "hex").copy(png); png.writeUInt32BE(1920, 16); png.writeUInt32BE(1080, 20);
  const send = (body: Buffer, type = "image/png", headers = {}) => fetch(`${s.base}/api/pictures?name=foto.jpg`, { method: "POST", headers: { "content-type": type, ...headers }, body: new Uint8Array(body) });
  const { name } = await (await send(png)).json() as { name: string };
  const [p] = (await s.call("/api/pictures")).json.items;
  assert.deepEqual([p.name, p.info.prompt, p.info.width, p.info.height, p.info.model], [name, "foto.jpg", 1920, 1080, ""]);
  assert.deepEqual([(await send(Buffer.from("ciao"))).status, (await send(png, "text/plain")).status, (await send(png, "image/png", { origin: "https://altrove.example" })).status], [400, 415, 403]);
  assert.equal((await s.q.gallery.source(name)).width, 1920);
  await fs.writeFile(path.join(s.q.gallery.dir, "vuota.png"), "");
  await assert.rejects(s.q.gallery.source("vuota.png"), /danneggiata/);
});
