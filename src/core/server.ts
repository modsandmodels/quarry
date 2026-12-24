import { createReadStream, promises as fs } from "node:fs";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import path from "node:path";
import { timingsToMetrics } from "./backends/shared.ts";
import { removeFromOpencode } from "./opencode.ts";
import type { Quarry } from "./quarry.ts";
import type { Lease } from "./engine.ts";
import { contextOf, UserError } from "./types.ts";

const TEXT_PATHS = new Set(["/v1/chat/completions", "/v1/completions", "/v1/messages", "/v1/responses", "/v1/embeddings"]);
const IMAGE_PATHS = new Set(["/v1/images/generations"]);
const MAX_BODY = 256 << 20;
const MIME: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png" };
const LOCAL = new Set(["127.0.0.1", "localhost", "[::1]"]);

/** Refuse other websites (Origin) and DNS rebinding (Host): this API starts programs. */
export function isLocal(h: http.IncomingHttpHeaders): boolean {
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
    if (size > MAX_BODY) throw new UserError("Richiesta troppo grande.", 413);
    parts.push(p);
  }
  return Buffer.concat(parts);
}

async function readObject(req: IncomingMessage): Promise<any> {
  let v: unknown;
  try { v = JSON.parse((await readBody(req)).toString("utf8") || "{}"); }
  catch (e) { if (e instanceof UserError) throw e; throw new UserError("JSON non valido."); }
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new UserError("Atteso un oggetto JSON.");
  return v;
}

/** The last complete "timings" object in the tail of a reply. */
export function findTimings(tail: string): unknown {
  const at = tail.lastIndexOf('"timings":{');
  const end = at < 0 ? -1 : tail.indexOf("}", at);
  if (end < 0) return null;
  try { return JSON.parse(tail.slice(at + 10, end + 1)); } catch { return null; }
}

export function snapshot(q: Quarry) {
  q.lastAsked = Date.now();
  const c = q.store.config;
  return {
    engine: q.engine.state, metrics: q.engine.metrics, system: q.system,
    models: q.models, notices: q.notices, opencodeError: q.opencodeError,
    settings: { port: c.port, modelDirs: c.modelDirs, idleMinutes: c.idleMinutes, syncOpencode: c.syncOpencode, autostart: q.autostartOn },
    backends: q.backends.map((b) => ({
      id: b.id, name: b.name, description: b.description, homepage: b.homepage, kind: b.kind, locate: b.locate, options: b.options,
      metrics: b.metrics, configuredPath: c.backends[b.id]?.path ?? null, detection: q.detections[b.id] ?? { installed: false },
    })),
  };
}

/** What the OpenCode plugin and other small clients need. Stable: see docs/api.md. */
export function status(q: Quarry) {
  q.lastAsked = Date.now();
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
  try { body = JSON.parse(raw.toString("utf8")); } catch { throw new UserError("JSON non valido."); }
  const kind = IMAGE_PATHS.has(url.pathname) ? "image" : "text";
  const id = typeof body?.model === "string" && body.model ? body.model : q.engine.state.model;
  if (!id) throw new UserError("Indica un modello nel campo \"model\".");
  const model = q.models.find((m) => m.id === id);
  if (model && model.kind !== kind) throw new UserError(`${model.name} non è adatto a questa richiesta.`);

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
    await forward(lease, url, headers, payload, res, gone.signal, (tail) => {
      const t = findTimings(tail);
      if (t) q.engine.reportMetrics(lease, timingsToMetrics(t));
    }, failStream);
  } finally { lease.release(); }
}

function imageBody(body: any, lease: Lease): string {
  const o = lease.model.options;
  const extra: any = { sample_params: { sample_steps: Number(body.steps ?? o.steps), guidance: { txt_cfg: Number(body.cfg ?? o.cfg) } }, seed: Number.isInteger(body.seed) ? body.seed : -1 };
  if (body.negative_prompt) extra.negative_prompt = String(body.negative_prompt);
  if (o.lora) extra.lora = [{ path: String(o.lora), multiplier: 1 }];
  return JSON.stringify({
    prompt: `${String(body.prompt ?? "")}<sd_cpp_extra_args>${JSON.stringify(extra)}</sd_cpp_extra_args>`,
    n: body.n ?? 1, size: body.size ?? "1024x1024", output_format: "png",
  });
}

function forward(lease: Lease, url: URL, headers: Record<string, string>, body: string | Buffer, res: ServerResponse, gone: AbortSignal,
  onTail: (tail: string) => void, failStream: (m: string, code: number) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const fail = (why: string) => {
      if (gone.aborted) return resolve();
      const message = `${lease.backend.name} ha interrotto la risposta: ${why}`;
      if (!res.headersSent) return reject(new UserError(message, 502));
      if (String(res.getHeader("content-type")).includes("event-stream") || early) failStream(message, 502); else res.destroy();
      resolve();
    };
    const early = res.headersSent;
    const up = http.request(lease.baseUrl + url.pathname + url.search, { method: "POST", headers: { ...headers, "content-length": Buffer.byteLength(body) }, agent: false }, (r) => {
      let tail = "";
      if (early && r.statusCode !== 200) {
        r.setEncoding("utf8");
        r.on("data", (d) => { tail = (tail + d).slice(0, 4000); });
        r.on("end", () => { failStream(tail || `HTTP ${r.statusCode}`, r.statusCode ?? 502); resolve(); });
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
        tail = (tail + d.toString("latin1")).slice(-16_384);
        if (!res.write(d)) { r.pause(); res.once("drain", () => r.resume()); }
      });
      r.on("end", () => { res.end(); onTail(tail); resolve(); });
      r.on("error", (e) => fail(e.message));
      r.on("aborted", () => fail("connessione chiusa"));
    });
    up.on("error", (e) => fail(lease.signal.aborted ? "il motore si è chiuso" : e.message));
    const stop = () => { up.destroy(); resolve(); };
    if (gone.aborted) return stop();
    gone.addEventListener("abort", stop, { once: true });
    up.end(body);
  });
}

export interface ServerOptions { uiDir?: string; waitNoticeMs?: number }

export function createServer(q: Quarry, { uiDir, waitNoticeMs = 4000 }: ServerOptions = {}): http.Server {
  const streams = new Set<ServerResponse>();
  let due = false;
  q.onChange(() => {
    if (due || !streams.size) return;
    due = true;
    setTimeout(() => { due = false; const d = `data: ${JSON.stringify(snapshot(q))}\n\n`; for (const s of streams) s.write(d); }, 100);
  });

  const api = async (req: IncomingMessage, res: ServerResponse, url: URL): Promise<unknown> => {
    const route = `${req.method} ${url.pathname}`;
    const id = /^\/api\/models\/([^/]+)$/.exec(url.pathname)?.[1];
    if (req.method !== "GET" && !/^application\/json\b/.test(req.headers["content-type"] ?? "")) throw new UserError("Serve Content-Type: application/json.", 415);
    if (route === "GET /api/status") return status(q);
    if (route === "GET /api/state") return snapshot(q);
    if (route === "GET /api/logs") return { lines: q.engine.logs };
    if (route === "GET /api/events") {
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store" });
      res.write(`data: ${JSON.stringify(snapshot(q))}\n\n`);
      streams.add(res);
      res.once("close", () => streams.delete(res));
      return undefined;
    }
    if (req.method === "GET") throw new UserError("Percorso inesistente.", 404);
    const b = await readObject(req);
    if (route === "POST /api/load") { if (typeof b.model !== "string") throw new UserError("Indica il modello."); await q.engine.load(b.model); return status(q); }
    if (route === "POST /api/unload") { await q.engine.unload(b.force === true); return status(q); }
    if (route === "POST /api/refresh") { await q.refresh(); return snapshot(q); }
    if (route === "POST /api/models") { if (typeof b.path !== "string" || !b.path) throw new UserError("Indica il file del modello."); return { id: await q.addModel(b.path, b.backend) }; }
    if (id && req.method === "PATCH") { await q.saveModel(decodeURIComponent(id), b); return snapshot(q); }
    if (id && req.method === "DELETE") { await q.removeModel(decodeURIComponent(id)); return snapshot(q); }
    if (route === "PATCH /api/settings") {
      for (const d of Array.isArray(b.modelDirs) ? b.modelDirs : [])
        if (!q.store.config.modelDirs.includes(d) && !(await q.exists(String(d)))) throw new UserError(`Cartella non trovata: ${d}`);
      if (b.autostart !== undefined) {
        if (typeof b.autostart !== "boolean") throw new UserError("L'opzione di avvio non è valida.");
        if (!q.autostart) throw new UserError("L'avvio automatico è disponibile solo nell'app installata.", 409);
        await q.autostart.set(b.autostart);
      }
      const wasSynced = q.store.config.syncOpencode;
      await q.store.update((c) => {
        for (const k of ["port", "modelDirs", "idleMinutes", "syncOpencode"] as const) if (b[k] !== undefined) (c as any)[k] = b[k];
        for (const [k, v] of Object.entries(b.backends ?? {})) c.backends[k] = typeof v === "string" && v ? { path: v } : {};
      });
      if (wasSynced && !q.store.config.syncOpencode) await removeFromOpencode();
      await q.refresh();
      if (b.syncOpencode === true) {
        // Report a refusal now rather than leaving a switch that looks on.
        try { await q.syncOpencode(); } catch (e) { await q.store.update((c) => { c.syncOpencode = false; }); throw e; }
      }
      return snapshot(q);
    }
    throw new UserError("Percorso inesistente.", 404);
  };

  const server = http.createServer(async (req, res) => {
    try {
      if (!isLocal(req.headers)) return send(res, 403, apiError("Richiesta rifiutata: origine non locale.", 403));
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (url.pathname.startsWith("/api/") || url.pathname.startsWith("/v1/")) await q.ready;
      if (url.pathname.startsWith("/api/")) {
        const out = await api(req, res, url);
        if (out !== undefined) send(res, 200, out);
        return;
      }
      if (req.method === "POST" && (TEXT_PATHS.has(url.pathname) || IMAGE_PATHS.has(url.pathname))) return await infer(q, req, res, url, waitNoticeMs);
      if (req.method === "GET" && url.pathname === "/v1/models")
        return send(res, 200, { object: "list", data: q.models.filter((m) => !m.problem).map((m) => ({
          id: m.id, object: "model", created: 0, owned_by: m.backend, name: m.name,
          context_length: contextOf(m),
          status: { value: q.engine.state.model === m.id && q.engine.state.status === "ready" ? "loaded" : "unloaded" },
        })) });
      if (req.method === "GET" && url.pathname === "/health") return send(res, 200, { status: "ok", service: "quarry" });
      if (req.method === "GET" && uiDir) {
        const root = path.resolve(uiDir), file = path.join(root, path.normalize(url.pathname === "/" ? "index.html" : decodeURIComponent(url.pathname)));
        if (file.startsWith(root + path.sep) && await fs.stat(file).then((s) => s.isFile(), () => false)) {
          res.writeHead(200, {
            "content-type": `${MIME[path.extname(file)] ?? "application/octet-stream"}; charset=utf-8`, "cache-control": "no-cache",
            "content-security-policy": "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'", "x-content-type-options": "nosniff",
          });
          createReadStream(file).pipe(res);
          return;
        }
      }
      send(res, 404, apiError("Percorso inesistente.", 404));
    } catch (e) {
      if (!res.destroyed) send(res, statusOf(e), apiError((e as Error).message, statusOf(e)));
    }
  });
  server.requestTimeout = 0; // a reply can last as long as the model needs
  return server;
}

export function listen(server: http.Server, port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once("error", (e: NodeJS.ErrnoException) => reject(e.code === "EADDRINUSE" ? new UserError(`La porta ${port} è già usata da un altro programma.`) : e));
    server.listen(port, "127.0.0.1", () => { const a = server.address(); resolve(a && typeof a === "object" ? a.port : port); });
  });
}
