import { promises as fs } from "node:fs";
import path from "node:path";
import { builtin } from "./backends/index.ts";
import { loadManifests } from "./backends/manifest.ts";
import { Engine, type Prepared } from "./engine.ts";
import os from "node:os";
import type { Autostart } from "./autostart.ts";
import { Studio } from "./draw.ts";
import { Gallery, SOUNDS } from "./gallery.ts";
import { Speaker, type SoundInfo } from "./speech.ts";
import { ALIGNER, SPEECH, Voices } from "./voices.ts";
import { isProfile } from "./loading.ts";
import { findModelFiles, findProjector, inspect, keepKnown } from "./modelfile.ts";
import { type AgentId, agents, writeGuide } from "./agents.ts";
import { type Cores, readCores } from "./cores.ts";
import { unknownParts } from "./pack.ts";
import { type SetId, SETS } from "./sets.ts";
import { Downloads } from "./downloads.ts";
import { Engines } from "./engines.ts";
import { Newspaper } from "./news.ts";
import { Mcp } from "./mcp.ts";
import { Hub } from "./hub.ts";
import { reapOrphan } from "./process.ts";
import { type SizeChoice, sizeProblem, sizesOf } from "./sizes.ts";
import { type SavedModel, Store } from "./store.ts";
import { forgetCards, freeMiB as unused, readSystem, type SystemInfo } from "./system.ts";
import type { Backend, Detection, Model, Options } from "./types.ts";
import { contextOf, UserError } from "./types.ts";
import { eachLimited, writeAtomic } from "./util.ts";
import { decimal, t, tr } from "./i18n.ts";

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "modello";
const POLL_MS = 1500;
/** Another file or engine under the same name is another load. */
const loadKey = (m: Model) => `${m.id}|${m.backend}|${m.sizeBytes}`;
/** Diffusion networks ship as GGUF too, but are not language models. */
const NOT_LANGUAGE = /qwen_?image|flux|sd3|sdxl|unet|wan|vae|clip|t5encoder/i;

export class Quarry {
  readonly home: string;
  readonly store: Store;
  readonly engine: Engine;
  backends: Backend[] = [...builtin];
  detections: Record<string, Detection> = {};
  models: Model[] = [];
  system: SystemInfo = { ram: { usedMiB: 0, totalMiB: 0, availableMiB: 0 }, gpus: [], engine: null };
  notices: string[] = [];
  private reaped = "";
  /** Why an agent's settings could not be written, by agent. */
  agentErrors: Partial<Record<AgentId | "guide", string>> = {};
  agentsFound: Partial<Record<AgentId, boolean>> = {};
  readonly hub: Hub;
  readonly downloads: Downloads;
  private listeners = new Set<() => void>();
  private timer: NodeJS.Timeout | undefined;
  private reading: Promise<void> | null = null;
  /** How long each model took last time, for the estimates. */
  private loads: Record<string, unknown> = {};
  private readonly loadsFile: string;

  private markReady!: () => void;
  /** Settled once the first scan is done. Requests that arrive earlier wait for it. */
  readonly ready = new Promise<void>((r) => { this.markReady = r; });

  /** Null where Quarry cannot start with the computer, as when run from the command line. */
  autostart: Autostart | null = null;
  autostartOn: boolean | null = null;
  /** Clients following the state live. With none, nothing is measured until somebody asks. */
  watchers = 0;
  private lastReading = 0;
  /** A reading describes the engine as it was at this count; any later change makes it old. */
  private engineChanges = 0;
  private readAt = -1;
  private scanning: Promise<void> = Promise.resolve();
  /** Names given to scanned files. Kept while Quarry runs: a name in use never passes to another file. */
  private readonly names = new Map<string, string>();
  /** Pictures made here. The desktop app points it at the system's own folder. */
  readonly gallery = new Gallery(path.join(os.homedir(), "Pictures", "Quarry"), () => this.store.config.pictures);
  readonly studio: Studio;
  /** Recordings made here, and the voices to make them with. */
  readonly sounds = new Gallery<SoundInfo>(path.join(os.homedir(), "Music", "Quarry"), () => this.store.config.sounds, SOUNDS);
  readonly voices: Voices;
  readonly speaker = new Speaker(this);
  readonly mcp = new Mcp(this);
  readonly engines: Engines;
  readonly news: Newspaper;
  /** The word aligner found among the models. */
  private aligner = "";
  /** The processor's two kinds of cores; null where there is only one. */
  cores: Cores | null = null;
  /** The port in use, which a new setting changes only at the next start. */
  port: number | null = null;

  constructor(home: string, engineOptions: { loadTimeoutMs?: number; graceMs?: number } = {}) {
    this.home = home;
    this.store = new Store(home);
    this.studio = new Studio(this, home);
    this.voices = new Voices(path.join(home, "voices"));
    this.hub = new Hub(home);
    this.downloads = new Downloads(home, this.hub, () => this.changed(), async (d) => { if (d.set) await this.addSet(d.set, d.dir); await this.refresh().catch(() => {}); });
    this.engines = new Engines(this);
    this.news = new Newspaper(this.engines.github, home, () => this.changed());
    this.loadsFile = path.join(home, "loads.json");
    this.engine = new Engine({
      ...engineOptions, pidFile: path.join(home, "engine.json"), onChange: () => { this.engineChanges++; this.changed(); },
      lastLoad: (m) => { const p = this.loads[loadKey(m)]; return isProfile(p) ? p : undefined; },
      saveLoad: (m, p) => { this.loads[loadKey(m)] = p; void writeAtomic(this.loadsFile, JSON.stringify(this.loads)).catch(() => {}); },
      advice: (p) => this.advice(p),
      prepare: (id) => this.prepare(id), checkMemory: (p) => this.checkMemory(p),
    });
  }

  onChange(f: () => void): () => void { this.listeners.add(f); return () => this.listeners.delete(f); }
  changed() { for (const f of this.listeners) f(); }

  async start(): Promise<void> {
    try {
      await this.store.load();
      const loads = await fs.readFile(this.loadsFile, "utf8").then(JSON.parse).catch(() => null);
      if (loads && typeof loads === "object" && !Array.isArray(loads)) this.loads = loads;
      if (await reapOrphan(path.join(this.home, "engine.json"))) this.notices.push(this.reaped = t`Stopped an engine left running by the previous session.`);
      await this.hub.load();
      await this.voices.sweep();
      await this.voices.load();
      await this.refresh();
    } finally { this.markReady(); }
    await this.downloads.start();
    this.engines.start();
    void this.news.sweep();
    void readCores().then((c) => { if (c) { this.cores = c; this.changed(); } }, () => {});
    this.timer = setInterval(() => void this.tick(), POLL_MS);
  }

  async close(): Promise<void> { clearInterval(this.timer); const drawing = Promise.all([this.studio.close(), this.speaker.close()]); await Promise.all([this.engine.close(), this.downloads.close(), this.engines.close(), this.news.close()]); await drawing; }

  private async tick(): Promise<void> {
    const idle = this.store.config.idleMinutes, e = this.engine;
    if (idle && e.state.status === "ready" && !e.state.inFlight && !e.state.waiting && Date.now() - e.lastUsed > idle * 60_000)
      await e.unload().catch(() => {});
    if (this.watchers) await this.read();
  }

  /** Measure the system and the engine now. Callers that overlap share one reading. */
  private read(): Promise<void> {
    return this.reading ??= (async () => {
      const at = this.engineChanges;
      try {
        const [sys] = await Promise.all([readSystem(this.engine.pid), this.engine.refreshMetrics()]);
        this.system = sys;
        this.lastReading = Date.now();
        this.readAt = at;
        this.changed();
      } catch (e) { this.engine.log(t`[quarry] could not read the metrics: ${(e as Error).message}`); }
      finally { this.reading = null; }
    })();
  }

  /** For an answer about the present: figures at most as old as a live client would see, and never from before the engine's last change. */
  async fresh(): Promise<void> {
    if (this.reading) await this.reading;
    // The engine can change while it is being measured. While one loads it changes all the time: do not chase it.
    for (let i = 0; i < 3 && (this.readAt !== this.engineChanges || Date.now() - this.lastReading >= POLL_MS); i++) await this.read();
  }

  backend(id: string): Backend | undefined { return this.backends.find((b) => b.id === id); }

  /** Models that would load if asked for. */
  usable(): Model[] { return this.models.filter((m) => !m.problem && this.detections[m.backend]?.installed); }

  /** Rescan folders, backends and user manifests. One scan at a time, so that an old one cannot undo a newer one. */
  refresh(): Promise<void> {
    const next = this.scanning.then(() => this.scan());
    this.scanning = next.catch(() => {});
    return next;
  }

  private async scan(): Promise<void> {
    const c = this.store.config;
    this.autostartOn = await this.autostart?.get().catch(() => false) ?? null;
    const user = await loadManifests(path.join(this.home, "backends"));
    const taken = new Set(builtin.map((b) => b.id));
    this.backends = [...builtin, ...user.backends.filter((b) => !taken.has(b.id))];
    this.notices = [...this.notices.filter((n) => n === this.reaped), ...(this.store.warning ? [this.store.warning] : []), ...user.errors,
      ...user.backends.filter((b) => taken.has(b.id)).map((b) => t`The engine "${b.id}" already exists: the added one is ignored.`)];
    this.detections = Object.fromEntries(await Promise.all(this.backends.map(async (b) =>
      [b.id, await b.detect(c.backends[b.id]?.path).catch((e): Detection => ({ installed: false, hint: (e as Error).message }))] as const)));

    for (const b of this.backends) {
      const d = this.detections[b.id]!;
      if (d.path && await this.engines.incomplete(b, d.path)) this.detections[b.id] = { installed: false, hint: t`This copy lacks what ${b.name} needs to start. Install it again: Quarry now adds it.` };
    }
    const files = new Set((await Promise.all(c.modelDirs.map((d) => findModelFiles(d)))).flat());
    const saved = new Map(c.models.map((m) => [m.path, m]));
    const entries: SavedModel[] = [...c.models.filter((m) => m.added || files.has(m.path))];
    const ids = new Set([...c.models.map((m) => m.id), ...this.names.values()]);
    for (const f of files) {
      if (saved.has(f)) continue;
      const base = slug(path.basename(f).replace(/(-00001-of-\d+)?\.\w+$/, "").replace(/^strata-/, ""));
      let id = this.names.get(f) ?? base;
      if (!this.names.has(f)) for (let n = 2; ids.has(id); n++) id = `${base}-${n}`;
      ids.add(id);
      this.names.set(f, id);
      entries.push({ id, path: f });
    }
    const models = await eachLimited(entries.filter((m) => !m.hidden), 8, (m) => this.describe(m));
    this.aligner = "";
    for (const f of files) if (!this.aligner && /align/i.test(path.basename(f)) && (await inspect(f)).audio === ALIGNER) this.aligner = f;
    keepKnown(entries.map((m) => m.path));
    this.models = models.filter((m): m is Model => m !== null).sort((a, b) => a.name.localeCompare(b.name));
    this.changed();
    await this.syncAgents();
  }

  private async describe(m: SavedModel): Promise<Model | null> {
    const info = await inspect(m.path);
    if (!m.added && !m.backend && (info.family || (info.architecture && NOT_LANGUAGE.test(info.architecture)) || (info.audio && !SPEECH[info.audio]))) return null;
    const candidates = this.backends.filter((b) => b.accepts(m.path));
    // An explicit choice wins; otherwise the first installed backend that reads this file.
    const b = (m.backend && this.backend(m.backend)) || (info.audio && this.backend("audio.cpp")) || candidates.find((c) => this.detections[c.id]?.installed) || candidates[0];
    const options: Options = Object.fromEntries((b?.options ?? []).map((o) => [o.key, m.options?.[o.key] ?? o.default]));
    const det = b && this.detections[b.id], unread = b?.like === "basalt" && info.parts && det?.path ? await unknownParts(det.path, info.parts).catch(() => []) : [];
    const speech = b?.kind === "speech" ? SPEECH[info.audio ?? ""] : undefined;
    let vision = options.vision !== undefined ? options.vision !== "off" : false;
    if (b?.like === "llama.cpp") vision = Boolean(options.mmproj || (await findProjector(m.path)));
    return {
      id: m.id, path: m.path, name: m.name ?? path.basename(m.path).replace(/(-00001-of-\d+)?\.\w+$/, ""), backend: b?.id ?? m.backend ?? "",
      kind: b?.kind ?? "text", options, sizeBytes: info.sizeBytes, contextLength: info.contextLength, ...(info.license ? { license: info.license } : {}), moe: info.moe, vision, ...(info.architecture ? { architecture: info.architecture } : {}), ...(unread.length ? { notice: t`${b!.name}${det!.version ? ` ${det!.version}` : ""} does not know a part of this file (${unread.join(", ")}): it probably needs a newer version.` } : {}), ...(info.architecture && b?.single?.test(info.architecture) ? { single: true } : {}), ...(b?.kind === "image" ? { sizes: sizesOf(info, m.sizes, m.size) } : {}),
      ...(speech ? { speech: { family: info.audio!, languages: Object.keys(speech.languages), builtin: this.voices.included.filter((v) => !this.voices.list.some((x) => x.id === v.id)).map(({ id, name }) => ({ id, name: tr(name) })), cues: speech.cues === true } } : {}),
      problem: info.problem ?? (b?.kind === "speech" && !speech ? t`Quarry cannot use this audio model${info.audio ? ` (${info.audio})` : ""}.` : undefined) ?? (b ? undefined : t`No engine reads this format.`),
    };
  }

  private async prepare(id: string): Promise<Prepared> {
    const known = this.models.find((m) => m.id === id);
    if (!known) throw new UserError(t`Unknown model "${id}". Available: ${this.models.map((m) => m.id).join(", ") || "-"}.`, 404);
    const backend = this.backend(known.backend);
    if (!backend) throw new UserError(known.problem ?? t`Unknown engine.`);
    // The disk may have changed since the last scan.
    const { problem, sizeBytes } = await inspect(known.path);
    if (problem) throw new UserError(`${known.name}: ${problem}`, 422);
    const det = await backend.detect(this.store.config.backends[backend.id]?.path);
    if (!det.installed || !det.path) throw new UserError(t`${backend.name} is not installed. ${det.hint ?? ""}`.trim(), 424);
    const model = { ...known, sizeBytes, options: { ...known.options } };
    if (backend.like === "llama.cpp" && !model.options.mmproj) model.options.mmproj = (await findProjector(model.path)) ?? "";
    if (model.kind === "speech" && !model.options.aligner) model.options.aligner = this.aligner;
    if ("context" in model.options) model.options.context = contextOf(model);
    if (model.single) model.options.parallel = backend.options.find((o) => o.key === "parallel")!.default; // the engine would refuse to start
    const binary = det.path;
    const choice = this.store.config.cores, cores = this.cores && choice !== "auto" ? { choice, cores: this.cores } : undefined, libraries = backend.needs?.cublas ? await this.engines.libraries() : undefined;
    const launch = (port: number) => backend.launch({ binary, model, port, options: model.options, accel: this.store.config.backends[backend.id]?.installed?.kind, cores, libraries });
    launch(1); // malformed options fail here, before the running model is stopped
    return { model, backend, binary, launch };
  }

  /** The engine refused the file: a newer version may read it. Said only where there is a reason to think so. */
  private advice({ model, backend }: Prepared): string {
    const u = this.engines.updates[backend.id];
    return `${model.notice ? ` ${model.notice}` : ""}${u ? ` ${t`${backend.name} ${u.tag} is out: updating it may help.`}` : ""}`;
  }

  /** A ready-made set has arrived: its main file becomes a model that knows where the others are. */
  async addSet(id: SetId, dir: string): Promise<void> {
    const set = SETS.find((s) => s.id === id);
    if (!set) return;
    const at = (f: string) => path.join(dir, ...f.split("/")), main = at(set.files.find((f) => !f.role)!.path);
    const options: Options = { ...set.options, ...Object.fromEntries(set.files.filter((f) => f.role && f.role !== "beside").map((f) => [f.role!, at(f.path)])) };
    await this.store.update((c) => {
      // The other files are not models to talk to.
      for (const f of set.files) if (f.role) { const p = at(f.path); if (!c.models.some((m) => m.path === p)) c.models.push({ id: slug(`${set.id}-${f.role}`), path: p, hidden: true }); }
      const old = c.models.find((m) => m.path === main);
      if (old) Object.assign(old, { added: true, hidden: false, backend: set.engine, options: { ...old.options, ...options } });
      else { let name = set.id as string; for (let n = 2; c.models.some((m) => m.id === name); n++) name = `${set.id}-${n}`; c.models.push({ id: name, path: main, name: set.name, backend: set.engine, added: true, options }); }
    });
  }

  /** How long this model's last load took; image engines read their weights later, so for them it is short. */
  loadMs(m: Model): number { const p = this.loads[loadKey(m)]; return isProfile(p) ? p.startMs + p.weightsMs + p.finishMs : 0; }

  /** Whether a model could be loaded, counting on what the current one would give back. The load itself looks again. */
  async room(m: Model): Promise<{ fits: boolean; needMiB: number; freeMiB: number }> {
    const { ram, gpus, engine } = await readSystem(this.engine.pid), spill = this.backend(m.backend)?.overflowsToDisk ?? false, room = gpus.map(unused);
    const needMiB = m.sizeBytes / (1 << 20), freeMiB = ram.availableMiB + (engine?.ramMiB ?? 0) + (engine?.vramMiB ?? 0) + (spill ? Math.max(0, ...room) : room.reduce((a, b) => a + b, 0));
    return { fits: spill || needMiB <= freeMiB, needMiB, freeMiB };
  }

  private async checkMemory({ model, backend }: Prepared): Promise<string | null> {
    forgetCards();
    const { ram, gpus } = await readSystem();
    const room = gpus.map(unused);
    // Refuse only what cannot fit even across all cards; engines that overflow to disk use one.
    const vram = backend.overflowsToDisk ? Math.max(0, ...room) : room.reduce((a, b) => a + b, 0);
    const need = model.sizeBytes / (1 << 20), free = ram.availableMiB + vram;
    if (need <= free) return null;
    const gib = (n: number) => decimal(n / 1024);
    const text = t`${model.name} takes ${gib(need)} GiB, but ${gib(ram.availableMiB)} GiB of RAM and ${gib(vram)} GiB of VRAM are free.`;
    if (!backend.overflowsToDisk) throw new UserError(t`Not enough memory. ${text} Close other programs or choose a smaller model.`, 507);
    return t`${text} Part of it will be read from the disk, and it will be slower.`;
  }

  async saveModel(id: string, patch: { name?: string; backend?: string; options?: Options; hidden?: boolean; sizes?: SizeChoice | null; size?: string }): Promise<void> {
    const cur = this.models.find((m) => m.id === id);
    if (!cur) throw new UserError(t`Model not found.`, 404);
    const b = this.backend(patch.backend ?? cur.backend);
    if (!b) throw new UserError(t`Unknown engine.`);
    const options = patch.options && checkOptions(b, patch.options);
    const sizes = patch.sizes && checkSizes(cur, patch.sizes);
    const wrong = patch.size === undefined ? null : cur.sizes ? sizeProblem(patch.size, cur.sizes.step) : t`${cur.name} does not make images.`;
    if (wrong) throw new UserError(wrong);
    await this.store.update((c) => {
      let m = c.models.find((x) => x.id === id);
      if (!m) c.models.push(m = { id, path: cur.path });
      if (typeof patch.name === "string" && patch.name.trim()) m.name = patch.name.trim();
      if (patch.backend) m.backend = patch.backend;
      if (options) m.options = { ...(patch.backend && patch.backend !== cur.backend ? {} : m.options), ...options };
      if (patch.size !== undefined) m.size = patch.size;
      if (patch.hidden !== undefined) m.hidden = patch.hidden;
      if (sizes && (sizes.added.length || sizes.hidden.length)) m.sizes = sizes; else if (patch.sizes !== undefined) delete m.sizes;
    });
    await this.refresh();
  }

  async addModel(file: string, backend?: string): Promise<string> {
    const p = path.resolve(file);
    if (backend && !this.backend(backend)) throw new UserError(t`Unknown engine.`);
    const info = await inspect(p);
    if (info.problem) throw new UserError(info.problem);
    if (!backend && (/\.safetensors$/i.test(p) || info.family || (info.architecture && NOT_LANGUAGE.test(info.architecture)))) backend = this.backends.find((b) => b.kind === "image")?.id;
    if (!backend && info.audio) backend = "audio.cpp";
    if (!backend && !this.backends.some((b) => b.accepts(p))) throw new UserError(t`No engine reads this format.`);
    const old = this.store.config.models.find((m) => m.path === p) ?? this.models.find((m) => m.path === p);
    const base = old?.id ?? slug(path.basename(p).replace(/\.\w+$/, ""));
    let id = base;
    await this.store.update((c) => {
      for (let n = 2; !old && (c.models.some((m) => m.id === id) || this.models.some((m) => m.id === id)); n++) id = `${base}-${n}`;
      const kept = c.models.find((m) => m.path === p);
      c.models = c.models.filter((m) => m.path !== p);
      c.models.push({ ...kept, id, path: p, added: true, hidden: false, ...(backend ? { backend } : {}) });
    });
    await this.refresh();
    return id;
  }

  /** Forget a model. The file on disk is never touched. */
  async removeModel(id: string): Promise<void> {
    if (this.engine.state.model === id && this.engine.state.status !== "error") throw new UserError(t`Unload the model first.`, 409);
    const m = this.models.find((x) => x.id === id);
    if (!m) throw new UserError(t`Model not found.`, 404);
    const scanned = (await Promise.all(this.store.config.modelDirs.map((d) => findModelFiles(d)))).flat().includes(m.path);
    await this.store.update((c) => {
      c.models = c.models.filter((x) => x.id !== id);
      if (scanned) c.models.push({ id, path: m.path, hidden: true });
    });
    await this.refresh();
  }

  /** Tell the agents the user chose about the models they may see. A refusal is kept for the settings page. */
  private async syncAgents(): Promise<void> {
    const c = this.store.config, port = this.port ?? c.port, errors: typeof this.agentErrors = {};
    const models = this.usable().filter((m) => m.kind === "text");
    await Promise.all(agents.map(async (a) => {
      this.agentsFound[a.id] = await a.found();
      if (c.agents[a.id].on) await a.sync(models.filter((m) => !c.agents[a.id].except.includes(m.id)), port, c.mcp).catch((e) => { errors[a.id] = (e as Error).message; });
    }));
    if (c.agentGuide) await writeGuide(this.backends, port).catch((e) => { errors.guide = (e as Error).message; });
    this.agentErrors = errors;
    this.changed();
  }

  async exists(dir: string): Promise<boolean> { return fs.stat(dir).then((s) => s.isDirectory(), () => false); }
}

/** What the user asked for, reduced to what differs from the model's own sizes. */
function checkSizes(m: Model, input: SizeChoice): SizeChoice {
  const s = m.sizes;
  if (!s) throw new UserError(t`${m.name} does not make images.`);
  if (![input.added, input.hidden].every(Array.isArray)) throw new UserError(t`The sizes are not valid.`);
  const added = [...new Set(input.added)].filter((x) => !s.native.includes(x)), hidden = [...new Set(input.hidden)].filter((x) => s.native.includes(x));
  for (const x of added) { const why = sizeProblem(x, s.step); if (why) throw new UserError(why); }
  if (added.length > 100) throw new UserError(t`Too many sizes.`);
  if (!added.length && hidden.length === s.native.length) throw new UserError(t`Keep at least one size.`);
  return { added, hidden };
}

export function checkOptions(b: Backend, input: Options): Options {
  const out: Options = {};
  for (const [k, v] of Object.entries(input)) {
    const o = b.options.find((x) => x.key === k);
    if (!o) throw new UserError(t`Unknown option for ${b.name}: ${k}.`);
    const want = o.type === "number" ? "number" : o.type === "switch" ? "boolean" : "string";
    if (typeof v !== want || (typeof v === "number" && !Number.isFinite(v))) throw new UserError(t`Invalid value for "${tr(o.label)}".`);
    if (typeof v === "number" && ((o.min !== undefined && v < o.min) || (o.max !== undefined && v > o.max))) throw new UserError(t`"${tr(o.label)}" must be between ${o.min} and ${o.max}.`);
    if (o.type === "select" && !o.choices?.includes(v as string)) throw new UserError(t`"${tr(o.label)}" does not accept "${v}".`);
    out[k] = v;
  }
  return out;
}
