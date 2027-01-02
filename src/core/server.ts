import { createReadStream, promises as fs } from "node:fs";
import { SETS } from "./sets.ts";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import os from "node:os";
import path from "node:path";
import { timingsToMetrics } from "./backends/shared.ts";
import { AGENTS, agents, removeGuide } from "./agents.ts";
import { guideText } from "./guide.ts";
import { loraFile } from "./draw.ts";
import { type Gallery, isPng, usableDir } from "./gallery.ts";
import { framed } from "./prompt.ts";
import { isOwnUser } from "./peer.ts";
import type { Quarry } from "./quarry.ts";
import { sample } from "./speech.ts";
import type { Lease } from "./engine.ts";
import { contextOf, UserError } from "./types.ts";
import { VERSION } from "./version.ts";
import { language, t, tr } from "./i18n.ts";

const TEXT_PATHS = new Set(["/v1/chat/completions", "/v1/completions", "/v1/messages", "/v1/responses", "/v1/embeddings"]);
const IMAGE_PATHS = new Set(["/v1/images/generations"]);
const MAX_BODY = 256 << 20;
const MIME: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png" };
/** Where to keep models, for those who have no folder yet. */
const SUGGESTED = path.join(os.homedir(), "Models");
const LOCAL = new Set(["127.0.0.1", "localhost", "[::1]"]);

/** Refuse other websites (Origin) and DNS rebinding (Host): this API starts programs. */
export function isLocal(h: http.IncomingHttpHeaders): boolean {
  // Browsers leave Origin out of plain cross-site GETs, but say where those come from.
  const site = h["sec-fetch-site"];
  if (site !== undefined && site !== "same-origin" && site !== "none") return false;
  let host: string;
  try { host = new URL(`http://${h.host}`).hostname; } catch { return false; }
  return LOCAL.has(host) && (h.origin === undefined || h.origin === `http://${h.host}`);
}

function send(res: ServerResponse, status: number, body: unknown) {
  if (res.headersSent) { res.end(); return; }
  const raw = Buffer.from(JSON.stringify(body));
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "content-length": raw.length, "cache-control": "no-store" });
  res.end(raw);
}
const apiError = (message: string, status: number) => ({ error: { message, type: status < 500 ? "invalid_request_error" : "server_error", code: status } });
/** 499 means the client left; HTTP has no such status to send. */
const statusOf = (e: unknown) => (e instanceof UserError ? (e.status === 499 ? 400 : e.status) : 500);

async function readBody(req: IncomingMessage): Promise<Buffer> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const p of req as AsyncIterable<Buffer>) {
    size += p.length;
    if (size > MAX_BODY) throw new UserError(t`The request is too large.`, 413);
    parts.push(p);
  }
  return Buffer.concat(parts);
}

async function readObject(req: IncomingMessage): Promise<any> {
  let v: unknown;
  try { v = JSON.parse((await readBody(req)).toString("utf8") || "{}"); }
  catch (e) { if (e instanceof UserError) throw e; throw new UserError(t`Invalid JSON.`); }
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new UserError(t`A JSON object is expected.`);
  return v;
}

/** The last complete "timings" object in the tail of a reply. */
export function findTimings(tail: string): unknown {
  const from = [...tail.matchAll(/"timings"\s*:\s*(?=\{)/g)].at(-1);
  if (!from) return null;
  const at = from.index + from[0].length;
  for (let end = tail.indexOf("}", at); end >= 0; end = tail.indexOf("}", end + 1))
    try { return JSON.parse(tail.slice(at, end + 1)); } catch { /* a nested object ended here */ }
  return null;
}

export function snapshot(q: Quarry) {
  const c = q.store.config;
  return {
    version: VERSION, engine: q.engine.state, metrics: q.engine.metrics, system: q.system,
    drawing: q.studio.current, drawn: q.studio.last, pictures: { version: q.studio.version, dir: q.gallery.target, usual: q.gallery.dir, trash: q.gallery.trash !== null },
    speaking: q.speaker.current, spoken: q.speaker.last, sounds: { version: q.speaker.version, dir: q.sounds.target, usual: q.sounds.dir, trash: q.sounds.trash !== null }, voices: q.voices.list,
    models: q.models, notices: q.notices, downloads: q.downloads.list(), hub: { user: q.hub.user },
    agents: agents.map((a) => ({ id: a.id, name: a.name, found: q.agentsFound[a.id] ?? false, error: q.agentErrors[a.id] ?? null, ...c.agents[a.id] })), guideError: q.agentErrors.guide ?? null,
    language: language(), job: q.engines.job, installedLast: q.engines.last, checking: q.engines.checking, news: q.news.found && { ...q.news.found, possible: q.news.possible }, update: q.news.update,
    settings: { suggestedDir: SUGGESTED, language: c.language, port: c.port, modelDirs: c.modelDirs, idleMinutes: c.idleMinutes, agentGuide: c.agentGuide, mcp: c.mcp, updates: c.updates, cores: c.cores, autostart: q.autostartOn },
    cores: q.cores && { performance: q.cores.performanceCores, efficiency: q.cores.efficiencyCores },
    sets: SETS.map((x) => ({ id: x.id, kind: x.kind, name: x.name, about: tr(x.about), engine: x.engine, license: x.license, bytes: x.files.reduce((a, f) => a + f.bytes, 0), here: q.models.some((m) => m.path.replaceAll("\\", "/").endsWith(`/${x.folder}/${x.files[0]!.path}`)) })),
    backends: q.backends.map((b) => ({
      id: b.id, name: b.name, description: tr(b.description), homepage: b.homepage, kind: b.kind, locate: b.locate, options: b.options.map((o) => ({ ...o, label: tr(o.label), ...(o.help ? { help: tr(o.help) } : {}) })),
      repo: b.repo ?? null, added: b.added ?? false, installed: q.engines.installed(b.id) && { tag: q.engines.installed(b.id)!.tag, variant: q.engines.installed(b.id)!.variant }, update: q.engines.updates[b.id] ?? null,
      metrics: b.metrics, overflowsToDisk: b.overflowsToDisk, configuredPath: c.backends[b.id]?.path ?? null, detection: q.detections[b.id] ?? { installed: false },
    })),
  };
}

/** What the OpenCode plugin and other small clients need. Stable: see docs/api.md. */
export function status(q: Quarry) {
  const s = q.engine.state, m = q.models.find((x) => x.id === s.model), b = s.backend ? q.backend(s.backend) : undefined;
  return {
    version: 1, status: s.status, progress: s.progress, load: s.load, error: s.error, warning: s.warning, inFlight: s.inFlight, waiting: s.waiting,
    model: s.model && { id: s.model, name: m?.name ?? s.model, moe: m?.moe ?? null },
    backend: b ? { id: b.id, name: b.name, metrics: b.metrics } : null,
    metrics: q.engine.metrics, system: q.system,
  };
}

async function infer(q: Quarry, req: IncomingMessage, res: ServerResponse, url: URL, waitNoticeMs: number) {
  const raw = await readBody(req);
  let body: any;
  try { body = JSON.parse(raw.toString("utf8")); } catch { throw new UserError(t`Invalid JSON.`); }
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new UserError(t`A JSON object is expected.`);
  const kind = IMAGE_PATHS.has(url.pathname) ? "image" : "text";
  const id = typeof body?.model === "string" && body.model ? body.model : q.engine.state.model;
  if (!id) throw new UserError(t`Name a model in the "model" field.`);
  const model = q.models.find((m) => m.id === id);
  if (model && model.kind !== kind) throw new UserError(t`${model.name} cannot answer this kind of request.`);

  const gone = new AbortController();
  res.once("close", () => gone.abort());
  // While a large model loads, a streaming client gets comments so that it does not give up. Until then a failure
  // is still a normal HTTP error.
  let beat: NodeJS.Timeout | undefined;
  const early = body.stream !== true ? undefined : setTimeout(() => {
    res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache" });
    res.write(": loading\n\n");
    beat = setInterval(() => res.write(": loading\n\n"), 5000);
  }, waitNoticeMs);
  const failStream = (message: string, code: number) => res.end(`data: ${JSON.stringify(apiError(message, code))}\n\n`);

  let lease: Lease;
  try { lease = await q.engine.acquire(id, gone.signal); }
  catch (e) {
    if (res.headersSent && !res.destroyed) return failStream((e as Error).message, statusOf(e));
    throw e;
  } finally { clearTimeout(early); clearInterval(beat); }

  try {
    if (gone.signal.aborted) return;
    const headers: Record<string, string> = { "content-type": "application/json", accept: req.headers.accept ?? "*/*" };
    for (const h of ["anthropic-version", "anthropic-beta", "x-session-id"]) if (typeof req.headers[h] === "string") headers[h] = req.headers[h] as string;
    let payload: string | Buffer = raw;
    if (kind === "image") payload = imageBody(body, lease);
    // Engines with their own metrics, and images, have no timings in the reply worth keeping a copy for.
    const onTail = lease.backend.readMetrics || kind === "image" ? null : (tail: string) => {
      const t = findTimings(tail);
      q.engine.reportMetrics(lease, t ? timingsToMetrics(t) : {}); // never the figures of an earlier reply
    };
    await forward(lease, url, headers, payload, res, gone.signal, onTail, failStream, kind === "text" ? q.mcp.watch(lease.model.id) : null);
  } finally { lease.release(); }
}

export function imageBody(body: any, lease: Lease): string {
  const o = lease.model.options;
  const extra: any = { sample_params: { sample_steps: Number(body.steps ?? o.steps), guidance: { txt_cfg: Number(lease.model.sizes?.cfg ?? body.cfg ?? o.cfg) } }, seed: Number.isInteger(body.seed) ? body.seed : -1 };
  if (body.negative_prompt) extra.negative_prompt = String(body.negative_prompt);
  // This route takes the name as a file path: only the engine's own API looks it up in --lora-model-dir.
  const lora = loraFile(o);
  if (lora) extra.lora = [{ path: lora.file, multiplier: 1 }];
  return JSON.stringify({
    prompt: `${framed(String(body.prompt ?? ""), lease.model.sizes)}<sd_cpp_extra_args>${JSON.stringify(extra)}</sd_cpp_extra_args>`,
    n: body.n ?? 1, size: body.size ?? "1024x1024", output_format: "png",
  });
}

function forward(lease: Lease, url: URL, headers: Record<string, string>, body: string | Buffer, res: ServerResponse, gone: AbortSignal,
  onTail: ((tail: string) => void) | null, failStream: (m: string, code: number) => void, watch: ((d: Buffer) => void) | null): Promise<void> {
  return new Promise((resolve, reject) => {
    // An engine that dies reports it more than once ("aborted", then "error"): only the first ending counts.
    let settled = false;
    const finish = () => { settled = true; resolve(); };
    const fail = (why: string) => {
      if (settled) return;
      settled = true;
      if (gone.aborted) return resolve();
      const message = t`${lease.backend.name} cut the answer short: ${why}`;
      if (!res.headersSent) return reject(new UserError(message, 502));
      if (String(res.getHeader("content-type")).includes("event-stream") || early) failStream(message, 502); else res.destroy();
      resolve();
    };
    const early = res.headersSent;
    const up = http.request(lease.baseUrl + url.pathname + url.search, { method: "POST", headers: { ...headers, "content-length": Buffer.byteLength(body) }, agent: false }, (r) => {
      let tail = "";
      r.on("error", (e) => fail(e.message));
      r.on("aborted", () => fail(t`connection closed`));
      if (early && r.statusCode !== 200) {
        r.setEncoding("utf8");
        r.on("data", (d) => { tail = (tail + d).slice(0, 4000); });
        r.on("end", () => { if (settled) return; failStream(tail || `HTTP ${r.statusCode}`, r.statusCode ?? 502); finish(); });
        return;
      }
      if (!early) {
        const out: Record<string, string> = { "content-type": r.headers["content-type"] ?? "application/json" };
        if (r.headers["content-length"]) out["content-length"] = r.headers["content-length"];
        if (r.headers["retry-after"]) out["retry-after"] = r.headers["retry-after"];
        for (const [k, v] of Object.entries(out)) res.setHeader(k, v);
        res.writeHead(r.statusCode ?? 502);
      }
      r.on("data", (d: Buffer) => {
        if (settled) return;
        watch?.(d);
        if (onTail) tail = (tail + d.toString("latin1")).slice(-16_384);
        if (!res.write(d)) { r.pause(); res.once("drain", () => r.resume()); }
      });
      r.on("end", () => { if (settled) return; res.end(); if (r.statusCode === 200) onTail?.(tail); finish(); });
    });
    up.on("error", (e) => fail(lease.signal.aborted ? t`the engine stopped` : e.message));
    const stop = () => { up.destroy(); finish(); };
    if (gone.aborted) return stop();
    gone.addEventListener("abort", stop, { once: true });
    up.end(body);
  });
}

/** A recording. Players ask for it in pieces when the user jumps to a point. */
function sendWav(req: IncomingMessage, res: ServerResponse, wav: Buffer, keep: boolean) {
  const r = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? ""), from = r ? Number(r[1]) : 0, to = Math.min(r?.[2] ? Number(r[2]) : Infinity, wav.length - 1);
  if (r && from > to) { res.writeHead(416, { "content-range": `bytes */${wav.length}` }); res.end(); return; }
  res.writeHead(r ? 206 : 200, { "content-type": "audio/wav", "content-length": to - from + 1, "accept-ranges": "bytes", "cache-control": keep ? "private, max-age=86400" : "no-store", "x-content-type-options": "nosniff", ...(r ? { "content-range": `bytes ${from}-${to}/${wav.length}` } : {}) });
  res.end(wav.subarray(from, to + 1));
}

export interface ServerOptions { uiDir?: string; waitNoticeMs?: number }

export function createServer(q: Quarry, { uiDir, waitNoticeMs = 4000 }: ServerOptions = {}): http.Server {
  /** Live clients, and whether each has yet to take in what it was sent. */
  const streams = new Map<ServerResponse, { full: boolean; missed: boolean }>();
  const event = () => `data: ${JSON.stringify(snapshot(q))}\n\n`;
  const push = (res: ServerResponse, text: string) => {
    const s = streams.get(res);
    if (!s) return;
    if (s.full) { s.missed = true; return; } // a stuck client gets one newest state later, not a growing pile
    if (res.write(text)) return;
    s.full = true;
    res.once("drain", () => { s.full = false; if (s.missed) { s.missed = false; push(res, event()); } });
  };
  let due = false;
  q.onChange(() => {
    if (due || !streams.size) return;
    due = true;
    setTimeout(() => { due = false; const text = event(); for (const s of streams.keys()) push(s, text); }, 100);
  });

  const api = async (req: IncomingMessage, res: ServerResponse, url: URL): Promise<unknown> => {
    const route = `${req.method} ${url.pathname}`;
    const id = /^\/api\/models\/([^/]+)$/.exec(url.pathname)?.[1];
    if (req.method !== "GET" && !/^application\/json\b/.test(req.headers["content-type"] ?? "") && !(route === "POST /api/pictures" && req.headers["content-type"] === "image/png")) throw new UserError(t`Content-Type: application/json is required.`, 415);
    if (route === "GET /api/status") { await q.fresh(); return status(q); }
    if (route === "GET /api/state") { await q.fresh(); return snapshot(q); }
    if (route === "GET /api/logs") return { lines: q.engine.logs };
    if (route === "GET /api/hub/search") return q.hub.search(url.searchParams.get("q") ?? "", url.searchParams.get("format") ?? "gguf", url.searchParams.get("sort") ?? "downloads", url.searchParams.get("cursor"));
    if (route === "GET /api/hub/repo") return q.hub.repo(url.searchParams.get("id") ?? "");
    if (route === "GET /api/hub/newer") {
      const program = q.detections.basalt?.path;
      return program ? q.hub.newer(url.searchParams.get("id") ?? "", url.searchParams.get("rev") ?? "", program) : {};
    }
    if (route === "GET /api/hub/readme") return { text: await q.hub.readme(url.searchParams.get("id") ?? "", url.searchParams.get("rev") ?? "") };
    if (route === "GET /api/hub/avatar") {
      const a = await q.hub.avatar(url.searchParams.get("name") ?? "");
      if (!a) throw new UserError(t`No picture.`, 404);
      res.writeHead(200, { "content-type": a.type, "content-length": a.data.length, "cache-control": "private, max-age=86400", "x-content-type-options": "nosniff" });
      res.end(a.data);
      return undefined;
    }
    const offered = req.method === "GET" && /^\/api\/engines\/([^/]+)$/.exec(url.pathname)?.[1];
    if (offered) return q.engines.offers(decodeURIComponent(offered));
    if (route === "GET /api/folder") return { path: await usableDir(url.searchParams.get("path")) };
    if (route === "GET /api/draw/estimate") return q.studio.estimate(url.searchParams.get("model"), url.searchParams.get("size"), url.searchParams.has("edit") ? { ...await q.gallery.source(url.searchParams.get("edit")), fast: url.searchParams.get("fast") === "true" } : undefined);
    if (route === "GET /api/pictures") return { items: await q.gallery.list() };
    if (req.method === "GET" && url.pathname.startsWith("/api/pictures/")) {
      let name: string;
      try { name = decodeURIComponent(url.pathname.slice("/api/pictures/".length)); } catch { throw new UserError(t`Image not found.`, 404); }
      const file = await q.gallery.file(name), { size } = await fs.stat(file);
      // Names are never used twice, so a picture can be kept as long as the window is open.
      res.writeHead(200, { "content-type": "image/png", "content-length": size, "cache-control": "private, max-age=86400", "x-content-type-options": "nosniff" });
      createReadStream(file).on("error", () => res.destroy()).pipe(res);
      return undefined;
    }
    if (route === "GET /api/sounds") return { items: await q.sounds.list() };
    const heard = req.method === "GET" && /^\/api\/(sounds|voices)\/([^/]+)$/.exec(url.pathname);
    if (heard) {
      let name: string;
      try { name = decodeURIComponent(heard[2]!); } catch { throw new UserError(t`Recording not found.`, 404); }
      sendWav(req, res, heard[1] === "voices" ? await sample(q, name) : await fs.readFile(await q.sounds.file(name)), heard[1] === "sounds");
      return undefined;
    }
    if (route === "GET /api/events") {
      await q.fresh();
      if (res.destroyed) return undefined;
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store" });
      streams.set(res, { full: false, missed: false });
      push(res, event());
      q.watchers++;
      res.once("close", () => { streams.delete(res); q.watchers--; });
      return undefined;
    }
    if (req.method === "GET") throw new UserError(t`No such path.`, 404);
    if (route === "POST /api/pictures") { // a PNG from outside, to be edited here
      const png = await readBody(req), name = url.searchParams.get("name")?.trim().slice(0, 200) || t`Image`;
      if (!isPng(png) || png.length < 24) throw new UserError(t`A PNG image is required.`);
      const info = { prompt: name, model: "", model_name: "", width: png.readUInt32BE(16), height: png.readUInt32BE(20), created_at: new Date().toISOString() };
      const saved = await q.gallery.save(png, info, q.gallery.target);
      q.studio.version++; q.changed();
      return { name: saved };
    }
    const b = await readObject(req);
    if (route === "POST /api/load") { if (typeof b.model !== "string") throw new UserError(t`Name the model.`); await q.engine.load(b.model); return status(q); }
    if (route === "POST /api/unload") { await q.engine.unload(b.force === true); return status(q); }
    if (route === "POST /api/hub/login") { await q.hub.login(b.token); q.changed(); return { user: q.hub.user }; }
    if (route === "POST /api/hub/logout") { await q.hub.logout(); q.changed(); return {}; }
    if (route === "POST /api/hub/sets") {
      const dirs = q.store.config.modelDirs, dir = b.dir ?? dirs[0], set = SETS.find((x) => x.id === b.id);
      if (!set) throw new UserError(t`Model not found.`, 404);
      if (!dir) throw new UserError(t`Choose a folder for the models first.`, 409);
      if (!dirs.includes(dir)) throw new UserError(t`The destination must be one of the model folders.`);
      const files = await q.hub.wanted(set.files), [main] = files;
      return { id: await q.downloads.add(main!.repo, main!.rev, set.name, files, dir, { id: set.id, folder: set.folder }) };
    }
    if (route === "POST /api/hub/downloads") {
      const dirs = q.store.config.modelDirs, dir = b.dir ?? dirs[0];
      if (!dir) throw new UserError(t`Choose a folder for the models first.`, 409);
      if (!dirs.includes(dir)) throw new UserError(t`The destination must be one of the model folders.`);
      // The list of files is read again here: a client only names what it wants.
      const repo = await q.hub.repo(String(b.repo ?? ""), b.rev), choice = repo.choices.find((c) => c.name === b.name), eye = b.projector ? repo.projectors.find((p) => p.path === b.projector) : null;
      if (!choice || eye === undefined) throw new UserError(t`This version is not in the repository.`, 404);
      return { id: await q.downloads.add(repo.id, repo.rev, choice.name, [...choice.files, ...(eye ? [eye] : [])], dir) };
    }
    const download = /^\/api\/hub\/downloads\/(\w+)$/.exec(url.pathname)?.[1];
    if (download && req.method === "POST") { await q.downloads.act(download, b.action); return {}; }
    if (route === "POST /api/engines") return { id: await q.engines.add(b.repo, b.like) };
    if (route === "POST /api/engines/check") { await q.engines.check(); return snapshot(q); }
    if (route === "POST /api/engines/cancel") { q.engines.cancel(); return {}; }
    const engine = /^\/api\/engines\/([^/]+)$/.exec(url.pathname)?.[1];
    if (engine && req.method === "POST") { await q.engines.install(decodeURIComponent(engine), b); return snapshot(q); }
    if (engine && req.method === "DELETE") { await q.engines.remove(decodeURIComponent(engine)); return snapshot(q); }
    if (route === "POST /api/update") { q.news.install(); return {}; }
    if (route === "POST /api/update/check") { await q.news.check(); q.changed(); return snapshot(q); }
    if (route === "POST /api/update/cancel") { q.news.cancel(); return {}; }
    if (route === "POST /api/update/restart") {
      if (b.force !== true && (q.engine.state.inFlight || q.studio.current || q.speaker.current)) throw new UserError(t`Quarry is at work. Restarting would stop it.`, 409);
      q.news.restart();
      return {};
    }
    if (route === "POST /api/draw") return { id: q.studio.start(b, b.dir == null ? undefined : await usableDir(b.dir), b.edit == null ? undefined : { ...await q.gallery.source(b.edit), fast: b.fast === true }) };
    if (route === "POST /api/draw/cancel") { q.studio.cancel(); return {}; }
    if (route === "POST /api/pictures/delete") {
      try { return { deleted: await q.gallery.remove(b.names) }; } finally { q.studio.version++; q.changed(); }
    }
    if (route === "POST /api/speak") return q.speaker.speak(b, b.dir == null ? undefined : await usableDir(b.dir));
    if (route === "POST /api/speak/cancel") { q.speaker.cancel(); return {}; }
    if (route === "POST /api/sounds/delete") {
      try { return { deleted: await q.sounds.remove(b.names) }; } finally { q.speaker.version++; q.changed(); }
    }
    if (route === "POST /api/voices") return q.speaker.createVoice(b);
    if (route === "POST /api/voices/preview") {
      const gone = new AbortController();
      res.once("close", () => gone.abort());
      const { wav, seed } = await q.speaker.preview(b, gone.signal);
      res.setHeader("x-seed", seed);
      sendWav(req, res, wav, false);
      return undefined;
    }
    const voice = /^\/api\/voices\/([^/]+)$/.exec(url.pathname)?.[1];
    if (voice && req.method === "DELETE") { await q.voices.remove(voice); q.changed(); return {}; }
    if (route === "POST /api/refresh") { await q.refresh(); return snapshot(q); }
    if (route === "POST /api/models") { if (typeof b.path !== "string" || !b.path) throw new UserError(t`Give the model file.`); return { id: await q.addModel(b.path, b.backend) }; }
    if (id && req.method === "PATCH") { await q.saveModel(decodeURIComponent(id), b); return snapshot(q); }
    if (id && req.method === "DELETE") { await q.removeModel(decodeURIComponent(id)); return snapshot(q); }
    if (route === "PATCH /api/settings") {
      if (Array.isArray(b.modelDirs) && b.modelDirs.includes(SUGGESTED)) await fs.mkdir(SUGGESTED, { recursive: true });
      for (const d of Array.isArray(b.modelDirs) ? b.modelDirs : [])
        if (!q.store.config.modelDirs.includes(d) && !(await q.exists(String(d)))) throw new UserError(t`Folder not found: ${d}`);
      if (b.autostart !== undefined) {
        if (typeof b.autostart !== "boolean") throw new UserError(t`The start option is not valid.`);
        if (!q.autostart) throw new UserError(t`Starting with the computer is only available in the installed app.`, 409);
      }
      const before = q.store.config;
      const folder = async (v: any, why: string): Promise<string | null | undefined> => {
        if (v === undefined) return undefined;
        if (!v || typeof v !== "object" || v.dir === undefined) throw new UserError(why);
        return v.dir === null ? null : usableDir(v.dir);
      };
      const dir = await folder(b.pictures, t`The image folder is not valid.`), heardIn = await folder(b.sounds, t`The recordings folder is not valid.`);
      const wanted = b.agents === undefined ? {} : b.agents;
      if (!wanted || typeof wanted !== "object" || Array.isArray(wanted) || Object.entries(wanted).some(([k, v]) => !AGENTS.includes(k as any) || !v || typeof v !== "object")) throw new UserError(t`The agent options are not valid.`);
      await q.store.update((c) => {
        for (const k of ["port", "language", "modelDirs", "idleMinutes", "agentGuide", "mcp", "updates", "cores"] as const) if (b[k] !== undefined) (c as any)[k] = b[k];
        const move = (p: typeof c.pictures, to: string | null | undefined, g: Gallery<any>) => { if (to === undefined) return; if (p.dir && p.dir !== to && !p.seen.includes(p.dir)) p.seen.push(p.dir); p.dir = to === g.dir ? null : to; };
        move(c.pictures, dir, q.gallery); move(c.sounds, heardIn, q.sounds);
        for (const k of AGENTS) if (wanted[k]) c.agents[k] = { on: wanted[k].on ?? c.agents[k].on, except: wanted[k].except ?? c.agents[k].except };
        for (const [k, v] of Object.entries(b.backends ?? {})) c.backends[k] = typeof v === "string" && v ? { path: v } : {};
      });
      // Last, and undone with the rest: a refused request changes nothing.
      if (b.autostart !== undefined) try { await q.autostart!.set(b.autostart); } catch (e) { await q.store.update((c) => { Object.assign(c, before); }); throw e; }
      const now = q.store.config;
      if (dir !== undefined) q.studio.version++; // the gallery now covers other folders
      if (heardIn !== undefined) q.speaker.version++;
      for (const a of agents) if (before.agents[a.id].on && !now.agents[a.id].on) await a.remove();
      if (before.agentGuide && !now.agentGuide) await removeGuide();
      await q.refresh();
      // Report a refusal now rather than leaving a switch that looks on.
      const refused = AGENTS.filter((k) => now.agents[k].on && !before.agents[k].on && q.agentErrors[k]), guide = now.agentGuide && !before.agentGuide && q.agentErrors.guide;
      if (refused.length || guide) {
        const why = [...refused.map((k) => q.agentErrors[k]), ...(guide ? [guide] : [])].join(" ");
        await q.store.update((c) => { for (const k of refused) c.agents[k].on = false; if (guide) c.agentGuide = false; });
        await q.refresh();
        throw new UserError(why, 409);
      }
      return snapshot(q);
    }
    throw new UserError(t`No such path.`, 404);
  };

  const server = http.createServer(async (req, res) => {
    try {
      if (!(await isOwnUser(req.socket))) return send(res, 403, apiError(t`Request refused: it comes from another user of this computer.`, 403));
      if (!isLocal(req.headers)) return send(res, 403, apiError(t`Request refused: it does not come from this computer.`, 403));
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (url.pathname.startsWith("/api/") || url.pathname.startsWith("/v1/")) await q.ready;
      if (url.pathname.startsWith("/api/")) {
        const out = await api(req, res, url);
        if (out !== undefined) send(res, 200, out);
        return;
      }
      if (req.method === "POST" && (TEXT_PATHS.has(url.pathname) || IMAGE_PATHS.has(url.pathname))) return await infer(q, req, res, url, waitNoticeMs);
      if (url.pathname === "/mcp") {
        await q.ready;
        if (!q.store.config.mcp) return send(res, 404, apiError(t`Tools for other models are turned off in the settings.`, 404));
        if (req.method !== "POST") { res.setHeader("allow", "POST"); return send(res, 405, apiError(t`POST only.`, 405)); }
        return await q.mcp.handle(req, res, (await readBody(req)).toString("utf8"), waitNoticeMs);
      }
      if (req.method === "POST" && url.pathname === "/v1/audio/speech") {
        const b = await readObject(req), gone = new AbortController();
        if (b.response_format !== undefined && b.response_format !== "wav") throw new UserError(t`Quarry only returns WAV: use "response_format": "wav".`);
        res.once("close", () => gone.abort());
        const wav = await q.speaker.once({ ...b, text: b.input }, gone.signal);
        if (!res.destroyed) sendWav(req, res, wav, false);
        return;
      }
      if (req.method === "GET" && url.pathname === "/v1/models")
        return send(res, 200, { object: "list", data: q.usable().map((m) => ({
          id: m.id, object: "model", created: 0, owned_by: m.backend, name: m.name,
          context_length: contextOf(m),
          status: { value: q.engine.state.model === m.id && q.engine.state.status === "ready" ? "loaded" : "unloaded" },
        })) });
      if (req.method === "GET" && url.pathname === "/agents.md") {
        await q.ready;
        res.writeHead(200, { "content-type": "text/markdown; charset=utf-8", "cache-control": "no-store" });
        res.end(guideText(q.backends, q.port ?? q.store.config.port));
        return;
      }
      if (req.method === "GET" && url.pathname === "/health") return send(res, 200, { status: "ok", service: "quarry", version: VERSION });
      if (req.method === "GET" && uiDir) {
        const root = path.resolve(uiDir), file = path.join(root, path.normalize(url.pathname === "/" ? "index.html" : decodeURIComponent(url.pathname)));
        if (file.startsWith(root + path.sep) && await fs.stat(file).then((s) => s.isFile(), () => false)) {
          res.writeHead(200, {
            "content-type": `${MIME[path.extname(file)] ?? "application/octet-stream"}; charset=utf-8`, "cache-control": "no-cache",
            "content-security-policy": "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'", "x-content-type-options": "nosniff",
          });
          if (path.basename(file) === "index.html") { res.end((await fs.readFile(file, "utf8")).replace('<html lang="en">', `<html lang="${language()}">`)); return; }
          createReadStream(file).pipe(res);
          return;
        }
      }
      send(res, 404, apiError(t`No such path.`, 404));
    } catch (e) {
      if (!res.destroyed) send(res, statusOf(e), apiError((e as Error).message, statusOf(e)));
    }
  });
  server.requestTimeout = 0; // a reply can last as long as the model needs
  return server;
}

export function listen(server: http.Server, port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once("error", (e: NodeJS.ErrnoException) => reject(e.code === "EADDRINUSE" ? new UserError(t`Port ${port} is already used by another program.`) : e));
    server.listen(port, "127.0.0.1", () => { const a = server.address(); resolve(a && typeof a === "object" ? a.port : port); });
  });
}
