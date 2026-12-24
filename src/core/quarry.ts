import { promises as fs } from "node:fs";
import path from "node:path";
import { builtin } from "./backends/index.ts";
import { loadManifests } from "./backends/manifest.ts";
import { Engine, type Prepared } from "./engine.ts";
import type { Autostart } from "./autostart.ts";
import { isProfile } from "./loading.ts";
import { findModelFiles, findProjector, inspect } from "./modelfile.ts";
import { syncOpencode } from "./opencode.ts";
import { reapOrphan } from "./process.ts";
import { type SavedModel, Store } from "./store.ts";
import { readSystem, type SystemInfo } from "./system.ts";
import type { Backend, Detection, Model, Options } from "./types.ts";
import { contextOf, UserError } from "./types.ts";
import { writeAtomic } from "./util.ts";

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "modello";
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
  opencodeError: string | null = null;
  private listeners = new Set<() => void>();
  private timer: NodeJS.Timeout | undefined;
  private polling = false;
  /** How long each model took last time, for the estimates. */
  private loads: Record<string, unknown> = {};
  private readonly loadsFile: string;

  private markReady!: () => void;
  /** Settled once the first scan is done. Requests that arrive earlier wait for it. */
  readonly ready = new Promise<void>((r) => { this.markReady = r; });

  /** Null where Quarry cannot start with the computer, as when run from the command line. */
  autostart: Autostart | null = null;
  autostartOn: boolean | null = null;
  /** When a client last asked for the state. */
  lastAsked = 0;
  private lastPoll = 0;

  constructor(home: string, engineOptions: { loadTimeoutMs?: number; graceMs?: number } = {}) {
    this.home = home;
    this.store = new Store(home);
    this.loadsFile = path.join(home, "loads.json");
    this.engine = new Engine({
      ...engineOptions, pidFile: path.join(home, "engine.json"), onChange: () => this.changed(),
      lastLoad: (m) => { const p = this.loads[loadKey(m)]; return isProfile(p) ? p : undefined; },
      saveLoad: (m, p) => { this.loads[loadKey(m)] = p; void writeAtomic(this.loadsFile, JSON.stringify(this.loads)).catch(() => {}); },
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
      if (await reapOrphan(path.join(this.home, "engine.json"))) this.notices.push("Chiuso un motore rimasto acceso dalla sessione precedente.");
      await this.refresh();
      await this.poll();
    } finally { this.markReady(); }
    this.timer = setInterval(() => void this.poll(), 1500);
  }

  async close(): Promise<void> { clearInterval(this.timer); await this.engine.close(); }

  private async poll(): Promise<void> {
    if (this.polling) return;
    // With no model and nobody looking there is nothing to measure: let the GPU sleep.
    const now = Date.now(), watched = this.listeners.size > 0 || now - this.lastAsked < 10_000;
    if (this.engine.state.status === "idle" && !watched && now - this.lastPoll < 30_000) return;
    this.lastPoll = now;
    this.polling = true;
    try {
      const [sys] = await Promise.all([readSystem(this.engine.pid), this.engine.refreshMetrics()]);
      this.system = sys;
      const idle = this.store.config.idleMinutes, e = this.engine;
      if (idle && e.state.status === "ready" && !e.state.inFlight && !e.state.waiting && Date.now() - e.lastUsed > idle * 60_000)
        await e.unload().catch(() => {});
      this.changed();
    } catch (e) { this.engine.log(`[quarry] lettura metriche non riuscita: ${(e as Error).message}`); }
    finally { this.polling = false; }
  }

  backend(id: string): Backend | undefined { return this.backends.find((b) => b.id === id); }

  /** Rescan folders, backends and user manifests. */
  async refresh(): Promise<void> {
    const c = this.store.config;
    this.autostartOn = await this.autostart?.get().catch(() => false) ?? null;
    const user = await loadManifests(path.join(this.home, "backends"));
    const taken = new Set(builtin.map((b) => b.id));
    this.backends = [...builtin, ...user.backends.filter((b) => !taken.has(b.id))];
    this.notices = [...this.notices.filter((n) => n.startsWith("Chiuso")), ...(this.store.warning ? [this.store.warning] : []), ...user.errors,
      ...user.backends.filter((b) => taken.has(b.id)).map((b) => `Il backend "${b.id}" esiste già: il file dell'utente è ignorato.`)];
    this.detections = Object.fromEntries(await Promise.all(this.backends.map(async (b) =>
      [b.id, await b.detect(c.backends[b.id]?.path).catch((e): Detection => ({ installed: false, hint: (e as Error).message }))] as const)));

    const files = new Set((await Promise.all(c.modelDirs.map((d) => findModelFiles(d)))).flat());
    const saved = new Map(c.models.map((m) => [m.path, m]));
    const entries: SavedModel[] = [...c.models.filter((m) => m.added || files.has(m.path))];
    const ids = new Set(c.models.map((m) => m.id));
    for (const f of files) {
      if (saved.has(f)) continue;
      const base = slug(path.basename(f).replace(/(-00001-of-\d+)?\.\w+$/, "").replace(/^strata-/, ""));
      let id = base;
      for (let n = 2; ids.has(id); n++) id = `${base}-${n}`;
      ids.add(id);
      entries.push({ id, path: f });
    }
    const models = await Promise.all(entries.filter((m) => !m.hidden).map((m) => this.describe(m)));
    this.models = models.filter((m): m is Model => m !== null).sort((a, b) => a.name.localeCompare(b.name));
    this.changed();
    await this.syncOpencode().catch(() => {});
  }

  private async describe(m: SavedModel): Promise<Model | null> {
    const info = await inspect(m.path);
    if (!m.added && info.architecture && NOT_LANGUAGE.test(info.architecture)) return null;
    const candidates = this.backends.filter((b) => b.accepts(m.path));
    // An explicit choice wins; otherwise the first installed backend that reads this file.
    const b = (m.backend && this.backend(m.backend)) || candidates.find((c) => this.detections[c.id]?.installed) || candidates[0];
    const options: Options = Object.fromEntries((b?.options ?? []).map((o) => [o.key, m.options?.[o.key] ?? o.default]));
    let vision = options.vision !== undefined ? options.vision !== "off" : false;
    if (b?.id === "llama.cpp") vision = Boolean(options.mmproj || (await findProjector(m.path)));
    return {
      id: m.id, path: m.path, name: m.name ?? path.basename(m.path).replace(/(-00001-of-\d+)?\.\w+$/, ""), backend: b?.id ?? m.backend ?? "",
      kind: b?.kind ?? "text", options, sizeBytes: info.sizeBytes, contextLength: info.contextLength, moe: info.moe, vision,
      problem: info.problem ?? (b ? undefined : "Nessun backend legge questo formato."),
    };
  }

  private async prepare(id: string): Promise<Prepared> {
    const known = this.models.find((m) => m.id === id);
    if (!known) throw new UserError(`Modello "${id}" sconosciuto. Disponibili: ${this.models.map((m) => m.id).join(", ") || "nessuno"}.`, 404);
    const backend = this.backend(known.backend);
    if (!backend) throw new UserError(known.problem ?? "Backend sconosciuto.");
    // The disk may have changed since the last scan.
    const { problem, sizeBytes } = await inspect(known.path);
    if (problem) throw new UserError(`${known.name}: ${problem}`, 422);
    const det = await backend.detect(this.store.config.backends[backend.id]?.path);
    if (!det.installed || !det.path) throw new UserError(`${backend.name} non è installato. ${det.hint ?? ""}`.trim(), 424);
    const model = { ...known, sizeBytes, options: { ...known.options } };
    if (backend.id === "llama.cpp" && !model.options.mmproj) model.options.mmproj = (await findProjector(model.path)) ?? "";
    if ("context" in model.options) model.options.context = contextOf(model);
    const binary = det.path;
    const launch = (port: number) => backend.launch({ binary, model, port, options: model.options });
    launch(1); // malformed options fail here, before the running model is stopped
    return { model, backend, binary, launch };
  }

  private async checkMemory({ model, backend }: Prepared): Promise<string | null> {
    const { ram, gpus } = await readSystem();
    const vram = Math.max(0, ...gpus.map((g) => g.totalMiB - g.usedMiB));
    const need = model.sizeBytes / (1 << 20), free = ram.availableMiB + vram;
    if (need <= free) return null;
    const gib = (n: number) => (n / 1024).toFixed(1).replace(".", ",");
    const text = `${model.name} occupa ${gib(need)} GiB, ma sono liberi ${gib(ram.availableMiB)} GiB di RAM e ${gib(vram)} GiB di VRAM.`;
    if (!backend.overflowsToDisk) throw new UserError(`Memoria insufficiente. ${text} Chiudi altri programmi o scegli un modello più piccolo.`, 507);
    return `${text} Una parte verrà letta dal disco e sarà più lento.`;
  }

  async saveModel(id: string, patch: { name?: string; backend?: string; options?: Options; hidden?: boolean }): Promise<void> {
    const cur = this.models.find((m) => m.id === id);
    if (!cur) throw new UserError("Modello non trovato.", 404);
    const b = this.backend(patch.backend ?? cur.backend);
    if (!b) throw new UserError("Backend sconosciuto.");
    const options = patch.options && checkOptions(b, patch.options);
    await this.store.update((c) => {
      let m = c.models.find((x) => x.id === id);
      if (!m) c.models.push(m = { id, path: cur.path });
      if (typeof patch.name === "string" && patch.name.trim()) m.name = patch.name.trim();
      if (patch.backend) m.backend = patch.backend;
      if (options) m.options = { ...(patch.backend && patch.backend !== cur.backend ? {} : m.options), ...options };
      if (patch.hidden !== undefined) m.hidden = patch.hidden;
    });
    await this.refresh();
  }

  async addModel(file: string, backend?: string): Promise<string> {
    const p = path.resolve(file);
    if (backend && !this.backend(backend)) throw new UserError("Backend sconosciuto.");
    const info = await inspect(p);
    if (info.problem) throw new UserError(info.problem);
    if (!backend && !this.backends.some((b) => b.accepts(p))) throw new UserError("Nessun backend legge questo formato.");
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
    if (this.engine.state.model === id && this.engine.state.status !== "error") throw new UserError("Scarica prima il modello.", 409);
    const m = this.models.find((x) => x.id === id);
    if (!m) throw new UserError("Modello non trovato.", 404);
    const scanned = (await Promise.all(this.store.config.modelDirs.map((d) => findModelFiles(d)))).flat().includes(m.path);
    await this.store.update((c) => {
      c.models = c.models.filter((x) => x.id !== id);
      if (scanned) c.models.push({ id, path: m.path, hidden: true });
    });
    await this.refresh();
  }

  async syncOpencode(): Promise<void> {
    if (!this.store.config.syncOpencode) return;
    try { await syncOpencode(this.models, this.store.config.port); this.opencodeError = null; }
    catch (e) { this.opencodeError = (e as Error).message; this.changed(); throw e; }
  }

  async exists(dir: string): Promise<boolean> { return fs.stat(dir).then((s) => s.isDirectory(), () => false); }
}

export function checkOptions(b: Backend, input: Options): Options {
  const out: Options = {};
  for (const [k, v] of Object.entries(input)) {
    const o = b.options.find((x) => x.key === k);
    if (!o) throw new UserError(`Opzione sconosciuta per ${b.name}: ${k}.`);
    const want = o.type === "number" ? "number" : o.type === "switch" ? "boolean" : "string";
    if (typeof v !== want || (typeof v === "number" && !Number.isFinite(v))) throw new UserError(`Valore non valido per "${o.label}".`);
    if (typeof v === "number" && ((o.min !== undefined && v < o.min) || (o.max !== undefined && v > o.max))) throw new UserError(`"${o.label}" deve essere tra ${o.min} e ${o.max}.`);
    if (o.type === "select" && !o.choices?.includes(v as string)) throw new UserError(`"${o.label}" non accetta "${v}".`);
    out[k] = v;
  }
  return out;
}
