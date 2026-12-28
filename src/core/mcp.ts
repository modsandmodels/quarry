import { randomBytes } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import http from "node:http";
import { timingsToMetrics } from "./backends/shared.ts";
import { usableDir } from "./gallery.ts";
import type { Quarry } from "./quarry.ts";
import { contextOf, type Model, UserError } from "./types.ts";
import { VERSION } from "./version.ts";

/** 2026-07-28 has no handshake: every request says its version. The older ones start with `initialize`. */
const MODERN = ["2026-07-28"], LEGACY = ["2025-11-25", "2025-06-18", "2025-03-26"];
const PASS_MS = 120_000;
/** A reply that asked for one of our tools is followed by the call within moments. */
const SEEN_MS = 30_000;
const CALL = /quarry_(check|ask|draw|speak)/;

const pass = { type: "string", description: "The pass from quarry_check for this model. Good for one call, within two minutes." };
const unload = { type: "boolean", description: "Only if quarry_check said that this call unloads the model you are running on, and that is acceptable: your next message will have to load it again." };
const model = (what: string) => ({ type: "string", description: `Id of ${what}, as listed by quarry_check.` });
const RULE = "Needs a fresh pass from quarry_check, called right before with the same model.";

export const TOOLS = [
  {
    name: "quarry_check", title: "Check resources", annotations: { readOnlyHint: true, openWorldHint: false },
    description: "Required before EVERY call to the other quarry tools. Lists the models on this computer, says how much memory is free, what is loaded and busy, and whether you yourself are the model loaded in Quarry: only one runs at a time, so calling another would unload you. With `model` it also judges that call and, if it can go ahead, gives a pass for it.",
    inputSchema: { type: "object", properties: {
      running_on: { type: "string", description: "The model you are, honestly: its Quarry id if you know you are served by Quarry, otherwise its usual name (for example \"claude-opus\"). If you cannot tell, say \"unknown\"." },
      model: model("the model you want to call"),
    }, required: ["running_on"] },
  },
  {
    name: "quarry_ask", title: "Ask a local model", annotations: { destructiveHint: false, openWorldHint: false },
    description: `Send a prompt to a local text model and get its answer. It sees nothing but what you write here. ${RULE}`,
    inputSchema: { type: "object", properties: { pass, model: model("a text model"), prompt: { type: "string" }, system: { type: "string", description: "Instructions for the model." }, max_tokens: { type: "integer", minimum: 1, description: "Limit of the answer, reasoning included." }, unload_me: unload }, required: ["pass", "model", "prompt"] },
  },
  {
    name: "quarry_draw", title: "Make a picture", annotations: { destructiveHint: false, openWorldHint: false },
    description: `Make a picture with a local image model and get the path of the PNG. ${RULE}`,
    inputSchema: { type: "object", properties: { pass, model: model("an image model"), prompt: { type: "string" }, size: { type: "string", description: "Like 1024x1024. Prefer one of the model's sizes." }, seed: { type: "integer", minimum: 0 }, dir: { type: "string", description: "Existing folder to save in, full path. Leave out for the usual one." }, unload_me: unload }, required: ["pass", "model", "prompt"] },
  },
  {
    name: "quarry_speak", title: "Read a text aloud", annotations: { destructiveHint: false, openWorldHint: false },
    description: `Read a text aloud with a local voice model and get the paths of the WAV files, with the time of every word beside each one (file.wav.json) when the aligner is installed. The same voice, seed and speed give the same recording again. ${RULE}`,
    inputSchema: { type: "object", properties: { pass, model: model("a voice model"), text: { type: "string", description: "Write numbers and abbreviations out in words. If the model has stage_directions, say how to act in square brackets, in English, where it changes: [whispering], [angry, shouting], [laughing]. They are not read aloud." }, voice: { type: "string", description: "Id of one of the model's voices." }, language: { type: "string", description: "Language code, en if left out." }, speed: { type: "number", minimum: 0.5, maximum: 2 }, seed: { type: "integer", minimum: 0 }, takes: { type: "integer", minimum: 1, maximum: 8, description: "Different versions of the same text." }, dir: { type: "string", description: "Existing folder to save in, full path. Leave out for the usual one." }, unload_me: unload }, required: ["pass", "model", "text"] },
  },
];
const INSTRUCTIONS = "Quarry runs AI models on this computer, one at a time, on hardware the user is also using. Before every single call to quarry_ask, quarry_draw or quarry_speak you must call quarry_check: it checks the free memory and whether you are yourself the model loaded in Quarry, and gives the pass that the call needs.";

interface Pass { model: string; engine: string; until: number; self: boolean }
interface Caller { /** The caller is the loaded model. */ self: boolean; seen: boolean }
const gib = (mib: number) => Math.round((mib / 1024) * 10) / 10;

/** Quarry's models as tools for other models. The check is enforced here: without a fresh one no call goes through. */
export class Mcp {
  private readonly q: Quarry;
  private readonly passes = new Map<string, Pass>();
  /** The loaded model asked for one of our tools, as seen in its own reply. */
  private seen: { model: string; at: number } | null = null;
  constructor(q: Quarry) { this.q = q; }

  /** Follows a reply on its way to the client. */
  watch(id: string): (d: Buffer) => void {
    let tail = "", found: { model: string; at: number } | null = null;
    return (d) => {
      if (found) { found.at = Date.now(); return; }
      tail = (tail + d.toString("latin1")).slice(-(d.length + 40));
      if (CALL.test(tail)) this.seen = found = { model: id, at: Date.now() };
      tail = tail.slice(-40);
    };
  }

  private engine(): string { const e = this.q.engine.state; return `${e.status}|${e.model}|${e.since}`; }

  /** Who is calling: what it says of itself, unless Quarry has just seen the loaded model make this call. */
  private caller(said: string): Caller {
    const e = this.q.engine.state, now = this.seen, loaded = e.status === "ready" ? this.q.models.find((m) => m.id === e.model) : undefined;
    this.seen = null; // one reply, one call
    if (!loaded) return { self: false, seen: false };
    if (now?.model === loaded.id && Date.now() - now.at < SEEN_MS) return { self: true, seen: true };
    const plain = said.trim().toLowerCase().replace(/^quarry\//, "");
    return { self: plain === loaded.id.toLowerCase() || plain === loaded.name.toLowerCase(), seen: false };
  }

  /** Why this call cannot be made now, or null. */
  private async refusal(m: Model | undefined, id: unknown): Promise<string | null> {
    const e = this.q.engine.state;
    if (!m) return `There is no model "${id}". Take the id from the list.`;
    if (m.problem) return `${m.name} cannot run: ${m.problem}`;
    if (!this.q.usable().includes(m)) return `${m.name} cannot run: its engine (${m.backend}) is not installed.`;
    if (e.status === "loading" || e.status === "stopping") return "Quarry is changing model right now. Check again in a while.";
    if (this.q.studio.current || this.q.speaker.current) return "Quarry is making a picture or a recording right now. Check again in a while.";
    if (e.model !== m.id && e.status === "ready" && (e.inFlight > 0 || e.waiting > 0)) return `${e.model} is answering somebody right now, and loading ${m.id} would have to wait and then unload it. Check again in a while.`;
    if (e.model === m.id && e.status === "ready") return null;
    const r = await this.q.room(m);
    return r.fits ? null : `Not enough memory for ${m.name}: it needs ${gib(r.needMiB)} GiB, and at most ${gib(r.freeMiB)} GiB can be freed. Do not close the user's programs: tell the user.`;
  }

  private async check(a: any): Promise<unknown> {
    if (typeof a.running_on !== "string" || !a.running_on.trim()) throw new UserError("Say which model you are in running_on.");
    await this.q.fresh();
    const { q } = this, e = q.engine.state, s = q.system, who = this.caller(a.running_on), target = a.model === undefined ? undefined : q.models.find((m) => m.id === a.model);
    const out: Record<string, unknown> = {
      you: who.self ? `You are ${e.model}, the model loaded in Quarry${who.seen ? " (Quarry saw it make this call)" : ""}. Calling any other model unloads you.` : "You are not the model loaded in Quarry.",
      loaded: e.status === "ready" ? { model: e.model, open_requests: e.inFlight, waiting: e.waiting, idle_seconds: e.inFlight ? 0 : Math.round((Date.now() - q.engine.lastUsed) / 1000) } : null, engine: e.status,
      free: { ram_gib: gib(s.ram.availableMiB), vram_gib: s.gpus.map((g) => (g.usedMiB === null ? null : gib(g.totalMiB - g.usedMiB))) },
      models: q.usable().map((m) => ({
        id: m.id, name: m.name, kind: m.kind, size_gib: gib(m.sizeBytes / 2 ** 20),
        ...(m.kind === "text" ? { context: contextOf(m), images: m.vision === true } : {}), ...(m.sizes ? { sizes: m.sizes.shown, prompt_in_english: m.sizes.framed === true } : {}),
        ...(m.speech ? { languages: m.speech.languages, stage_directions: m.speech.cues, voices: [...q.voices.list.map((v) => ({ id: v.id, name: v.name, description: v.description })), ...m.speech.builtin.map((v) => ({ id: v.id, name: v.name }))] } : {}),
      })),
    };
    if (a.model === undefined) return { ...out, next: "To call a model, check again with its id in `model`: you will get the pass." };
    const why = await this.refusal(target, a.model);
    if (why) return { ...out, allowed: false, why };
    const swaps = e.status === "ready" && e.model !== a.model;
    for (const [k, p] of this.passes) if (p.until < Date.now()) this.passes.delete(k);
    const token = randomBytes(9).toString("base64url");
    this.passes.set(token, { model: a.model, engine: this.engine(), until: Date.now() + PASS_MS, self: who.self });
    return { ...out, allowed: true, pass: token, effect: !swaps ? (e.model === a.model ? "The model is already loaded." : "The model has to be loaded first.")
      : who.self ? `This call unloads you (${e.model}). Go ahead only if it is worth it, with unload_me: true; your next message will load you again, which can take minutes.`
      : `This call unloads ${e.model}. If it was used moments ago somebody may be working with it: ask the user first.` };
  }

  /** Spends the pass and looks at everything again: what was true at the check may not be now. */
  private async admit(a: any, kind: Model["kind"]): Promise<Model> {
    const p = this.passes.get(a.pass), again = "Call quarry_check again, with this model, right before the call.";
    this.passes.delete(a.pass);
    if (!p || p.until < Date.now()) throw new UserError(`No valid pass: it is missing, already used or older than two minutes. ${again}`);
    if (p.model !== a.model) throw new UserError(`This pass is for ${p.model}. ${again}`);
    if (p.engine !== this.engine()) throw new UserError(`Quarry has changed since the check. ${again}`);
    const m = this.q.models.find((x) => x.id === a.model), who = this.caller("");
    if (m && m.kind !== kind) throw new UserError(`${m.name} is a ${m.kind} model: use the tool for that.`);
    const why = await this.refusal(m, a.model);
    if (why) throw new UserError(why);
    const e = this.q.engine.state;
    if ((p.self || who.self) && e.status === "ready" && e.model !== m!.id && a.unload_me !== true) throw new UserError(`You are ${e.model}, and this call would unload you. If that is acceptable check again, then call with unload_me: true.`);
    return m!;
  }

  private async ask(a: any, signal: AbortSignal): Promise<string> {
    if (typeof a.prompt !== "string" || !a.prompt.trim()) throw new UserError("prompt is empty.");
    if (a.max_tokens !== undefined && !(Number.isInteger(a.max_tokens) && a.max_tokens > 0)) throw new UserError("max_tokens must be a positive whole number.");
    const m = await this.admit(a, "text"), lease = await this.q.engine.acquire(m.id, signal);
    try {
      const body = Buffer.from(JSON.stringify({ model: m.id, messages: [...(a.system ? [{ role: "system", content: String(a.system) }] : []), { role: "user", content: a.prompt }], ...(a.max_tokens ? { max_tokens: a.max_tokens } : {}) }));
      const j = await new Promise<any>((resolve, reject) => {
        const r = http.request(`${lease.baseUrl}/v1/chat/completions`, { method: "POST", agent: false, signal: AbortSignal.any([signal, lease.signal]), headers: { "content-type": "application/json", "content-length": body.length } }, (res) => {
          let text = "";
          res.setEncoding("utf8"); res.on("data", (d) => { text += d; }); res.on("error", reject);
          res.on("end", () => { let v: any = null; try { v = JSON.parse(text); } catch { /* reported below */ } if (res.statusCode === 200 && v) resolve(v); else reject(new UserError(v?.error?.message ?? `The engine answered ${res.statusCode}.`, 502)); });
        });
        r.on("error", (e) => reject(signal.aborted ? e : new UserError(`${lease.backend.name} stopped while answering.`, 502)));
        r.end(body);
      });
      if (!lease.backend.readMetrics) this.q.engine.reportMetrics(lease, j.timings ? timingsToMetrics(j.timings) : {});
      const c = j.choices?.[0], text = typeof c?.message?.content === "string" ? c.message.content.trim() : "", cut = c?.finish_reason === "length";
      return text ? text + (cut ? "\n\n[Cut at max_tokens]" : "") : cut ? "[No answer: max_tokens ran out while the model was reasoning. Raise it.]" : "[The model gave an empty answer.]";
    } finally { lease.release(); }
  }

  private async call(name: string, a: any, signal: AbortSignal): Promise<string> {
    const json = (v: unknown) => JSON.stringify(v, null, 1);
    if (name === "quarry_check") return json(await this.check(a));
    if (name === "quarry_ask") return this.ask(a, signal);
    const dir = a.dir === undefined ? undefined : await usableDir(a.dir);
    if (name === "quarry_draw") {
      await this.admit(a, "image");
      const { studio, gallery } = this.q, cancel = () => studio.cancel();
      const id = studio.start({ model: a.model, prompt: a.prompt, size: a.size, seed: a.seed }, dir);
      signal.addEventListener("abort", cancel, { once: true });
      await studio.settled();
      signal.removeEventListener("abort", cancel);
      const r = studio.last;
      if (r?.id !== id || !r.names.length) throw new UserError((r?.id === id && r.error) || "The picture was cancelled.", 502);
      return json({ files: await Promise.all(r.names.map((n) => gallery.file(n))), ...(r.note ? { note: r.note } : {}) });
    }
    await this.admit(a, "speech");
    const cancel = () => this.q.speaker.cancel(), work = this.q.speaker.speak({ model: a.model, text: a.text, voice: a.voice, language: a.language, speed: a.speed, seed: a.seed, takes: a.takes }, dir);
    signal.addEventListener("abort", cancel, { once: true });
    const r = await work;
    signal.removeEventListener("abort", cancel);
    if (r.error || !r.files.length) throw new UserError(r.error ?? "The recording was cancelled.", 502);
    return json({ files: r.files, ...(r.note ? { note: r.note } : {}) });
  }

  /** One message, one reply. `patience`: how long a call may stay silent before the client gets signs of life. */
  async handle(req: IncomingMessage, res: ServerResponse, raw: string, patience = 4000): Promise<void> {
    const reply = (status: number, body: unknown) => { const b = Buffer.from(JSON.stringify(body)); res.writeHead(status, { "content-type": "application/json", "content-length": b.length, "cache-control": "no-store" }); res.end(b); };
    let m: any;
    try { m = JSON.parse(raw); } catch { return reply(400, { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }); }
    const known = m && typeof m === "object" && !Array.isArray(m) && m.jsonrpc === "2.0" && typeof m.method === "string", id = known ? m.id ?? null : null;
    const fail = (status: number, code: number, message: string, data?: unknown) => reply(status, { jsonrpc: "2.0", id, error: { code, message, ...(data ? { data } : {}) } });
    if (!known) return fail(400, -32600, "Expected one JSON-RPC request.");
    if (m.id === undefined) { res.writeHead(202); res.end(); return; }

    const meta = m.params?._meta ?? {}, said = meta["io.modelcontextprotocol/protocolVersion"], header = req.headers["mcp-protocol-version"], version = said ?? header, modern = said !== undefined || MODERN.includes(String(header));
    if (version !== undefined && ![...MODERN, ...LEGACY].includes(version)) return fail(400, -32022, "Unsupported protocol version", { supported: [...MODERN, ...LEGACY], requested: version });
    if (modern) {
      const wrong = header !== said ? "MCP-Protocol-Version" : req.headers["mcp-method"] !== m.method ? "Mcp-Method" : m.method === "tools/call" && req.headers["mcp-name"] !== m.params?.name ? "Mcp-Name" : null;
      if (wrong) return fail(400, -32020, `Header mismatch: ${wrong} does not match the request body.`);
    }
    const serverInfo = { name: "quarry", title: "Quarry", version: VERSION }, capabilities = { tools: {} };
    const full = (r: object, cached = false) => ({ jsonrpc: "2.0", id, result: { ...r, ...(modern ? { resultType: "complete", ...(cached ? { ttlMs: 3_600_000, cacheScope: "private" } : {}), _meta: { "io.modelcontextprotocol/serverInfo": serverInfo } } : {}) } });
    if (m.method === "server/discover") return reply(200, full({ supportedVersions: [...MODERN, ...LEGACY], capabilities, instructions: INSTRUCTIONS }, true));
    if (m.method === "initialize" && !modern) return reply(200, full({ protocolVersion: LEGACY.includes(m.params?.protocolVersion) ? m.params.protocolVersion : LEGACY[0], capabilities, serverInfo, instructions: INSTRUCTIONS }));
    if (m.method === "ping" && !modern) return reply(200, full({}));
    if (m.method === "tools/list") return reply(200, full({ tools: TOOLS }, true));
    if (m.method !== "tools/call") return fail(modern ? 404 : 200, -32601, `Method not found: ${m.method}`);
    if (!TOOLS.some((t) => t.name === m.params?.name)) return fail(200, -32602, `Unknown tool: ${m.params?.name}`);

    const gone = new AbortController(), began = Date.now(), stream = /text\/event-stream/.test(req.headers.accept ?? ""), token = meta.progressToken;
    res.once("close", () => gone.abort());
    const event = (v: unknown) => res.write(`event: message\ndata: ${JSON.stringify(v)}\n\n`);
    // Loading a model can take minutes: without a word some clients give up.
    const sign = () => {
      if (!res.headersSent) res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", "x-accel-buffering": "no" });
      const e = this.q.engine.state;
      if (token === undefined) res.write(": working\n\n");
      else event({ jsonrpc: "2.0", method: "notifications/progress", params: { progressToken: token, progress: Math.round((Date.now() - began) / 1000), message: e.status === "loading" ? `Loading ${e.model}` : "Working" } });
    };
    let beat: NodeJS.Timeout | undefined;
    const first = stream ? setTimeout(() => { sign(); beat = setInterval(sign, 5000); }, patience) : undefined;
    let result: object;
    try {
      const a = m.params.arguments ?? {};
      if (typeof a !== "object" || Array.isArray(a)) throw new UserError("arguments must be an object.");
      result = { content: [{ type: "text", text: await this.call(m.params.name, a, gone.signal) }] };
    } catch (e) { result = { content: [{ type: "text", text: (e as Error).message }], isError: true }; }
    finally { clearTimeout(first); clearInterval(beat); }
    if (res.destroyed) return;
    if (res.headersSent) { event(full(result)); res.end(); } else reply(200, full(result));
  }
}
