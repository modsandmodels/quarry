import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import http from "node:http";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { appImage, type Copy, installer } from "../src/core/news.ts";
import { studio, tempHome, until } from "./helpers.ts";

const skip = process.platform === "win32" && "l'AppImage è di Linux", there = (f: string) => fs.access(f).then(() => true, () => false);

/** A Quarry that can be updated, and a GitHub that offers 99.0.0. */
async function shop(t: TestContext, { sha = null as string | null, body = Buffer.alloc(300_000, "nuovo"), models = {} } = {}) {
  const s = await studio(t, models), log: string[] = [], slow = { ms: 0 }, asked: string[] = [];
  const server = http.createServer(async (req, res) => {
    asked.push(req.url!);
    if (req.url!.startsWith("/dl/")) {
      const from = Number(/bytes=(\d+)-/.exec(req.headers.range ?? "")?.[1] ?? 0);
      res.writeHead(206, { "content-range": `bytes ${from}-${body.length - 1}/${body.length}` });
      res.write(body.subarray(from, from + 150_000)); await new Promise((r) => setTimeout(r, slow.ms)); return void res.end(body.subarray(from + 150_000));
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(req.url!.includes("quarry/releases") ? releases : []));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const base = `http://127.0.0.1:${(server.address() as any).port}`;
  const release = (v: string) => ({ tag_name: `v${v}`, published_at: "2027-02-01T00:00:00Z", body: "Novità", html_url: "", assets: [{ name: `Quarry-${v}.bin`, state: "uploaded", size: body.length, digest: sha ?? `sha256:${createHash("sha256").update(body).digest("hex")}`, browser_download_url: `${base}/dl/Quarry-${v}.bin` }] });
  const releases: any[] = [release("99.0.0")];
  s.q.news["github"].base = base;
  const copy: Copy = { file: (v) => `Quarry-${v}.bin`, place: async (f) => { log.push(`messo ${(await fs.readFile(f)).equals(body)}`); }, restart: () => { log.push("riavviato"); } };
  s.q.news.copy = copy;
  const state = async () => (await s.call("/api/state")).json, check = () => s.call("/api/update/check", {});
  return { ...s, log, slow, asked, releases, release, state, check };
}

test("aggiornamento: avvisa soltanto; scarica al clic, e riavvia solo a un secondo clic", async (t) => {
  const s = await shop(t);
  assert.equal((await s.call("/api/update", {})).status, 409);
  await s.check();
  const a = await s.state();
  assert.deepEqual([a.news.version, a.news.possible, a.update, s.asked.some((u) => u.startsWith("/dl/"))], ["99.0.0", true, null, false]);
  assert.equal((await s.call("/api/update/restart", {})).status, 409);
  s.slow.ms = 300;
  assert.equal((await s.call("/api/update", {})).status, 200);
  await until(async () => (await s.state()).update.progress === 0.5);
  await s.call("/api/update", {}); // a second click changes nothing
  await until(() => s.q.news.update?.status === "ready");
  assert.deepEqual([s.log, s.asked.filter((u) => u.startsWith("/dl/")).length], [["messo true"], 1]);
  await s.check();
  assert.equal(s.q.news.update?.status, "ready");
  assert.equal((await s.call("/api/update/restart", {})).status, 200);
  assert.deepEqual(s.log, ["messo true", "riavviato"]);
  // Something newer still comes out before the restart.
  s.releases.unshift({ ...s.release("99.1.0"), published_at: "2027-02-02T00:00:00Z" });
  await s.check();
  assert.deepEqual([(await s.state()).news.version, s.q.news.update], ["99.1.0", null]);
});

test("aggiornamento: un file diverso da quello pubblicato non viene installato, e si può annullare", async (t) => {
  const s = await shop(t, { sha: `sha256:${"0".repeat(64)}` });
  await s.check(); await s.call("/api/update", {});
  await until(() => s.q.news.update?.status === "error");
  assert.match(s.q.news.update!.error!, /danneggiato/);
  assert.deepEqual([s.log, await fs.readdir(path.join(s.home, "update"))], [[], []]);
  s.slow.ms = 3000;
  await s.call("/api/update", {});
  await until(() => s.q.news.update!.progress === 0.5);
  await s.call("/api/update/cancel", {});
  await until(() => s.q.news.update === null);
  assert.deepEqual(s.log, []);
});

test("aggiornamento: senza SHA-256, o dove Quarry non può sostituirsi, resta la pagina di download", async (t) => {
  const s = await shop(t, { sha: "" });
  await s.check();
  assert.deepEqual([(await s.state()).news.possible, (await s.call("/api/update", {})).status], [false, 409]);
  s.releases[0] = { ...s.releases[0], assets: [{ ...s.releases[0].assets[0], digest: `sha256:${"0".repeat(64)}` }] };
  await s.check();
  assert.equal((await s.state()).news.possible, true);
  s.q.news.copy = null;
  assert.equal((await s.state()).news.possible, false);
});

test("aggiornamento: non interrompe un modello che risponde senza conferma", async (t) => {
  const s = await shop(t, { models: { lento: { tokens: 100, delay: 100 } } });
  await s.check(); await s.call("/api/update", {}); await until(() => s.q.news.update?.status === "ready");
  const lease = await s.q.engine.acquire("lento", new AbortController().signal);
  assert.equal((await s.call("/api/update/restart", {})).status, 409);
  assert.equal((await s.call("/api/update/restart", { force: true })).status, 200);
  lease.release();
  assert.equal(s.log.at(-1), "riavviato");
});

test("aggiornamento: i file avanzati spariscono, quello di una versione in arrivo resta", async (t) => {
  const s = await shop(t), dir = path.join(s.home, "update");
  await fs.mkdir(dir, { recursive: true });
  for (const f of ["Quarry-1.0.0-win-x64.exe", "Quarry-99.0.0.bin", "Quarry-98.0.0-win-x64.exe", "altro"]) await fs.writeFile(path.join(dir, f), "x");
  await s.q.news.sweep();
  assert.deepEqual((await fs.readdir(dir)).sort(), ["Quarry-98.0.0-win-x64.exe"]);
  await fs.writeFile(path.join(dir, "Quarry-99.0.0.bin"), "x");
  await s.check();
  assert.deepEqual(await fs.readdir(dir), ["Quarry-99.0.0.bin"]);
});

test("aggiornamento: l'AppImage viene sostituita al suo posto, anche dietro un collegamento", { skip }, async (t) => {
  const home = await tempHome(t), app = path.join(home, "Quarry.AppImage"), link = path.join(home, "q"), from = path.join(home, "scaricato");
  await fs.writeFile(app, "vecchio"); await fs.symlink(app, link); await fs.writeFile(from, "nuovo");
  const running = await fs.open(app), c = (await appImage(link, () => {}))!;
  assert.equal(c.file("1.2.3"), "Quarry-1.2.3-linux-x86_64.AppImage");
  await c.place(from);
  assert.deepEqual([await fs.readFile(app, "utf8"), (await fs.stat(app)).mode & 0o777, (await fs.lstat(link)).isSymbolicLink(), await there(from), await there(`${app}.new`)], ["nuovo", 0o755, true, false, false]);
  assert.equal(await running.readFile("utf8"), "vecchio"); // the copy still running keeps its file
  await running.close();
  await fs.chmod(home, 0o500);
  try { if (process.getuid!() !== 0) assert.equal(await appImage(app, () => {}), null); } finally { await fs.chmod(home, 0o700); }
});

test("aggiornamento: su Windows solo la copia installata si aggiorna, non quella portatile", async (t) => {
  const home = await tempHome(t), program = path.join(home, "Quarry.exe"), started: string[] = [];
  assert.equal(await installer(program, () => {}), null);
  await fs.writeFile(path.join(home, "Uninstall Quarry.exe"), "");
  const c = (await installer(program, (f) => { started.push(f); }))!;
  assert.equal(c.file("1.2.3"), "Quarry-1.2.3-win-x64.exe");
  await c.place("setup.exe"); c.restart();
  assert.deepEqual(started, ["setup.exe"]);
});
