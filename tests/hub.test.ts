import "./italian.ts";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { promises as fs } from "node:fs";
import http from "node:http";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { choicesOf } from "../src/core/hub.ts";
import { listen } from "../src/core/server.ts";
import { studio, until } from "./helpers.ts";

const REV = "a".repeat(40), TOKEN = "hf_" + "x".repeat(20);
interface Site { files: Record<string, Buffer>; gated?: boolean; cut?: number; corrupt?: boolean; slow?: number; ignoreRange?: boolean; status?: number }

/** A stand-in for huggingface.co, whose files live on another host as the real ones do. */
async function site(t: TestContext, how: Site) {
  const seen: { url: string; auth?: string; range?: string; host: "hub" | "cdn" }[] = [];
  const cdn = http.createServer(async (req, res) => {
    const f = how.files[decodeURIComponent(req.url!.slice(1))]!, from = how.ignoreRange ? 0 : Number(/bytes=(\d+)-/.exec(req.headers.range ?? "")?.[1] ?? 0);
    seen.push({ host: "cdn", url: req.url!, auth: req.headers.authorization, range: req.headers.range });
    if (how.status) { res.writeHead(how.status); res.end(); return; }
    const body = Buffer.from(f.subarray(from));
    if (how.corrupt) body[0]! ^= 1;
    res.writeHead(how.ignoreRange ? 200 : 206, { "content-length": body.length, ...(how.ignoreRange ? {} : { "content-range": `bytes ${from}-${f.length - 1}/${f.length}` }) });
    if (how.cut && body.length > how.cut) { res.write(body.subarray(0, how.cut), () => setTimeout(() => res.destroy(), 20)); return; }
    for (let i = 0; i < body.length && !res.destroyed; i += 20_000) { res.write(body.subarray(i, i + 20_000)); if (how.slow) await new Promise((r) => setTimeout(r, how.slow)); }
    res.end();
  });
  const cdnPort = await listen(cdn, 0);
  const hub = http.createServer((req, res) => {
    const u = new URL(req.url!, "http://x"), json = (o: unknown, s = 200, h = {}) => { res.writeHead(s, { "content-type": "application/json", ...h }); res.end(JSON.stringify(o)); };
    seen.push({ host: "hub", url: req.url!, auth: req.headers.authorization });
    const known = req.headers.authorization === `Bearer ${TOKEN}`;
    if (u.pathname === "/api/whoami-v2") return known ? json({ name: "prova" }) : json({ error: "no" }, 401);
    if (u.pathname === "/api/models") return u.searchParams.get("cursor") ? json([{ id: "a/c", downloads: 1 }]) : json([{ id: "a/b", downloads: 5, likes: 2, gated: "auto" }, { id: "../x" }], 200, { link: `<${base}/api/models?cursor=dopo>; rel="next"` });
    if (u.pathname === "/api/organizations/buono/overview") return json({ avatarUrl: `${base}/faccia.png` });
    if (u.pathname === "/api/users/persona/overview") return json({ avatarUrl: `${base}/faccia.svg` });
    if (u.pathname === "/api/organizations/furbo/overview") return json({ avatarUrl: `http://localhost:${cdnPort}/x.png` });
    if (u.pathname.startsWith("/faccia")) { res.writeHead(200, { "content-type": u.pathname.endsWith("svg") ? "image/svg+xml" : "image/png" }); res.end("png"); return; }
    if (u.pathname === `/a/b/resolve/${REV}/README.md`) { res.end("---\nlicense: mit\n---\n# Ciao\n---\nfine"); return; }
    if (how.gated && !known) return json({ error: "gated" }, 401);
    if (u.pathname === "/api/models/a/b") return json({ sha: REV, gated: how.gated });
    if (u.pathname.startsWith("/api/models/a/b/tree/")) return json(Object.entries(how.files).map(([p, b]) => ({ type: "file", path: p, size: b.length, lfs: { oid: createHash("sha256").update(b).digest("hex"), size: b.length } })));
    const f = /^\/a\/b\/resolve\/a{40}\/(.+)$/.exec(u.pathname)?.[1];
    if (f) { res.writeHead(302, { location: `http://localhost:${cdnPort}/${f}` }); res.end(); return; }
    json({}, 404);
  });
  const base = `http://127.0.0.1:${await listen(hub, 0)}`;
  t.after(() => { for (const s of [hub, cdn]) { s.closeAllConnections(); s.close(); } });
  const s = await studio(t, {});
  s.q.hub.base = base; s.q.downloads.retryMs = 10;
  await s.call("/api/settings", { modelDirs: [s.dir] }, "PATCH");
  const get = (name: string, extra = {}) => s.call("/api/hub/downloads", { repo: "a/b", rev: REV, name, ...extra });
  const state = () => s.q.downloads.list()[0];
  return { ...s, seen, get, state, how };
}
/** A file Quarry accepts as a whole model. */
const basalt = (n: number) => { const b = randomBytes(n); return b; };

test("Hugging Face: parti riunite, proiettori e bozze separati, serie incomplete escluse", () => {
  const f = (p: string) => ({ path: p, size: 1, sha256: "0".repeat(64) });
  const { choices, projectors } = choicesOf(["Q8/m-00002-of-00002.gguf", "Q8/m-00001-of-00002.gguf", "Q4/m-00001-of-00003.gguf", "mmproj-F16.gguf", "MTP/mtp-m.gguf", "m-NVFP4.basalt", "g-01.basalt", "g-02.basalt", "llama-13.basalt", "README.md", "delta.bin"].map(f));
  assert.deepEqual(choices.map((c) => [c.name, c.files.length]).sort(), [["Q8/m", 2], ["g", 2], ["llama-13", 1], ["m-NVFP4", 1]].sort());
  assert.equal(choices.find((c) => c.name === "Q8/m")!.files[0]!.path, "Q8/m-00001-of-00002.gguf");
  assert.deepEqual(projectors.map((p) => p.path), ["mmproj-F16.gguf"]);
});

test("Hugging Face: ricerca a pagine e accesso, col token mai esposto né mandato altrove", async (t) => {
  const s = await site(t, { gated: true, files: { "m.basalt": basalt(50_000) } });
  const first = (await s.call("/api/hub/search?format=basalt&q=x")).json;
  assert.deepEqual([first.items.map((i: any) => i.id), first.next], [["a/b"], "dopo"]);
  assert.equal((await s.call(`/api/hub/search?format=basalt&cursor=${first.next}`)).json.items[0].id, "a/c");
  assert.equal((await s.call("/api/hub/search?format=zip")).status, 400);
  assert.equal((await s.call("/api/hub/search?format=gguf&sort=x")).status, 400);
  assert.equal((await s.call("/api/hub/repo?id=../../etc")).status, 400);
  assert.equal((await s.call("/api/hub/repo?id=a/b")).status, 403);
  assert.equal((await s.call("/api/hub/login", { token: "sbagliato" })).status, 400);
  assert.equal((await s.call("/api/hub/login", { token: "hf_" + "y".repeat(20) })).status, 401);
  assert.deepEqual((await s.call("/api/hub/login", { token: ` ${TOKEN} ` })).json, { user: "prova" });
  const state = await s.call("/api/state");
  assert.equal(state.json.hub.user, "prova");
  assert.ok(!state.text.includes(TOKEN));
  if (process.platform !== "win32") assert.equal((await fs.stat(path.join(s.home, "huggingface.json"))).mode & 0o777, 0o600);
  assert.equal((await s.get("m")).status, 200);
  await until(() => s.state()?.status === "done");
  assert.ok(s.seen.some((r) => r.host === "cdn") && s.seen.filter((r) => r.host === "cdn").every((r) => r.auth === undefined));
  await s.call("/api/hub/logout", {});
  await assert.rejects(fs.stat(path.join(s.home, "huggingface.json")));
});

test("download: riprende dal byte giusto, compare solo intero", async (t) => {
  const file = basalt(300_000), s = await site(t, { cut: 70_000, files: { "Q4/m-00001-of-00002.gguf": file, "Q4/m-00002-of-00002.gguf": basalt(1000) } });
  assert.equal((await s.get("Q4/m")).status, 200);
  assert.equal((await s.get("Q4/m")).status, 409);
  await until(() => s.state()?.status === "done");
  assert.deepEqual(await fs.readdir(path.join(s.dir, "b", "Q4")), ["m-00001-of-00002.gguf", "m-00002-of-00002.gguf"]);
  assert.deepEqual(await fs.readFile(path.join(s.dir, "b", "Q4", "m-00001-of-00002.gguf")), file);
  const ranges = s.seen.filter((r) => r.host === "cdn").map((r) => r.range);
  assert.ok(ranges.length >= 5 && new Set(ranges).size >= 5, String(ranges));
  await until(() => s.q.models.some((m) => m.path.includes("m-00001")));
});

test("download: pausa, chiusura di Quarry e annullamento", async (t) => {
  const file = basalt(400_000), s = await site(t, { slow: 15, files: { "m.basalt": file } });
  const { id } = (await s.get("m")).json, act = (action: string) => s.call(`/api/hub/downloads/${id}`, { action });
  await until(() => (s.state()?.doneBytes ?? 0) > 60_000);
  await act("pause");
  const at = s.state()!.doneBytes, folder = path.join(s.dir, "b");
  assert.deepEqual([s.state()!.status, (await fs.readdir(folder))[0]!.endsWith(".part"), at < file.length], ["paused", true, true]);
  await act("resume");
  await until(() => s.state()!.doneBytes > at);
  assert.ok(Number(/=(\d+)/.exec(s.seen.at(-1)!.range!)![1]) >= at);
  // Quarry closes in the middle, and another one takes over.
  await s.q.downloads.close();
  const { Downloads } = await import("../src/core/downloads.ts");
  const again = new Downloads(s.home, s.q.hub, () => {}, async () => {});
  await again.start();
  await until(() => again.list()[0]?.status === "done");
  assert.deepEqual(await fs.readFile(path.join(folder, "m.basalt")), file);
  await again.close();
  await fs.rm(folder, { recursive: true });
  const third = new Downloads(s.home, s.q.hub, () => {}, async () => {}), repo = await s.q.hub.repo("a/b");
  const other = await third.add("a/b", REV, "m", repo.choices[0]!.files, s.dir);
  await until(() => third.list()[0]!.doneBytes > 0);
  await third.act(other, "cancel");
  await assert.rejects(fs.stat(folder));
  assert.deepEqual(third.list(), []);
  await third.close();
});

test("download: dati corrotti, server che ignora la ripresa, file già presenti, nomi malevoli", async (t) => {
  const file = basalt(200_000), s = await site(t, { corrupt: true, files: { "m.basalt": file } }), out = path.join(s.dir, "b", "m.basalt");
  const { id } = (await s.get("m")).json, act = (action: string) => s.call(`/api/hub/downloads/${id}`, { action });
  await until(() => s.state()?.status === "error");
  assert.match(s.state()!.error!, /danneggiato/);
  await assert.rejects(fs.stat(out));
  s.how.corrupt = false; s.how.cut = 90_000;
  s.q.downloads.retryMs = 400;
  await act("resume");
  await until(() => s.state()!.doneBytes >= 90_000);
  s.how.cut = undefined; s.how.ignoreRange = true;
  await until(() => s.state()?.status === "done");
  assert.deepEqual(await fs.readFile(out), file);
  // The same file is recognised; another one under its name is left alone.
  await s.get("m"); await until(() => s.state()?.status === "done");
  await fs.writeFile(out, "mio");
  await s.get("m"); await until(() => s.state()?.status === "error");
  assert.match(s.state()!.error!, /non lo sovrascrive/);
  assert.equal(await fs.readFile(out, "utf8"), "mio");
  await s.call(`/api/hub/downloads/${s.state()!.id}`, { action: "cancel" });
  assert.equal(await fs.readFile(out, "utf8"), "mio");
  const sha256 = "0".repeat(64);
  for (const p of ["../x.basalt", "a/../../x.basalt", "/x.basalt", ".x/y.basalt", "a\\..\\x.basalt", "c:x.basalt"]) await assert.rejects(s.q.downloads.add("a/b", REV, "x", [{ path: p, size: 1, sha256 }], s.dir), /non valido/, p);
  await assert.rejects(s.q.downloads.add("a/b", REV, "x", [{ path: "x.basalt", size: 2 ** 52, sha256 }], s.dir), /Spazio insufficiente/);
  assert.equal((await s.get("m", { dir: "/" })).status, 400);
  assert.equal((await s.get("altro")).status, 404);
});

test("Hugging Face: descrizione senza intestazione, immagini degli autori solo sicure", async (t) => {
  const s = await site(t, { files: {} });
  assert.equal((await s.call(`/api/hub/readme?id=a/b&rev=${REV}`)).json.text, "# Ciao\n---\nfine");
  assert.equal((await s.call("/api/hub/readme?id=a/b&rev=main")).status, 400);
  const face = (n: string) => fetch(`${s.base}/api/hub/avatar?name=${encodeURIComponent(n)}`);
  const good = await face("buono");
  assert.deepEqual([good.status, good.headers.get("content-type"), await good.text()], [200, "image/png", "png"]);
  for (const bad of ["persona", "furbo", "nessuno", "../x", ""]) assert.equal((await face(bad)).status, 404, bad);
  assert.ok(!s.seen.some((r) => r.host === "cdn"));
});
