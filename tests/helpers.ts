import "./italian.ts";
import { promises as fs } from "node:fs";
import type http from "node:http";
import os from "node:os";
import path from "node:path";
import type { TestContext } from "node:test";
import { Quarry } from "../src/core/quarry.ts";
import { createServer, listen } from "../src/core/server.ts";
import { sleep } from "../src/core/util.ts";

export const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
export async function until(f: () => unknown, ms = 5000) { for (const end = Date.now() + ms; !(await f());) { if (Date.now() > end) throw new Error("tempo scaduto"); await sleep(15); } }

/** `first` is waited for before the folder goes: hooks run in order, and one that fails skips those after it. */
export async function tempHome(t: TestContext, first?: () => Promise<unknown>): Promise<string> {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "quarry-test-"));
  t.after(async () => { try { await first?.(); } finally { await fs.rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); } });
  return home;
}

/** The head of an audio.cpp file: all that Quarry reads of it. */
export const audioGguf = (family: string): Buffer => {
  const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; }, u64 = (n: number) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; }, str = (s: string) => Buffer.concat([u64(s.length), Buffer.from(s)]);
  return Buffer.concat([Buffer.from("GGUF"), u32(3), u64(0), u64(2), str("general.architecture"), u32(8), str("audiocpp"), str("audiocpp.model_spec.family"), u32(8), str(family)]);
};

/** A complete Quarry on a random port, with fake models and its own folders. */
export async function studio(t: TestContext, models: Record<string, object>, opt: { metrics?: string; overflowsToDisk?: boolean; waitNoticeMs?: number } = {}) {
  let close = async () => {};
  const home = await tempHome(t, () => close()), dir = path.join(home, "models");
  await fs.mkdir(dir); await fs.mkdir(path.join(home, "backends"));
  await fs.writeFile(path.join(home, "backends", "fake.json"), JSON.stringify({
    id: "fake", executable: path.parse(process.execPath).name, extensions: [".fake"], metrics: opt.metrics, overflowsToDisk: opt.overflowsToDisk,
    args: [path.join(import.meta.dirname, "fake-engine.mjs"), "{model}", "{port}", "{id}"],
  }));
  for (const [id, how] of Object.entries(models)) await fs.writeFile(path.join(dir, `${id}.fake`), JSON.stringify(how));
  await fs.writeFile(path.join(home, "config.json"), JSON.stringify({ agentGuide: false, modelDirs: [], backends: { fake: { path: path.dirname(process.execPath) } }, models: Object.keys(models).map((id) => ({ id, path: path.join(dir, `${id}.fake`), added: true })) }));
  const q = new Quarry(home, { graceMs: 300, loadTimeoutMs: 10_000 });
  q.voices.shipped = path.join(import.meta.dirname, "..", "assets", "voices");
  await q.start();
  const server: http.Server = createServer(q, { waitNoticeMs: opt.waitNoticeMs });
  const base = `http://127.0.0.1:${await listen(server, 0)}`;
  close = async () => { server.closeAllConnections(); server.close(); await q.close(); };
  const call = async (p: string, body?: unknown, method = body === undefined ? "GET" : "POST", headers: Record<string, string> = {}) => {
    const r = await fetch(base + p, { method, headers: { "content-type": "application/json", ...headers }, body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body) });
    const text = await r.text();
    let json: any = null; try { json = JSON.parse(text); } catch { /* event stream */ }
    return { status: r.status, text, json };
  };
  const chat = (model: string, extra: object = {}) => call("/v1/chat/completions", { model, messages: [], ...extra });
  return { q, home, dir, base, call, chat };
}
