import type { Backend, Health, Launch, Metrics, Model } from "./types.ts";
import { NO_METRICS, UserError } from "./types.ts";
import { LoadTracker, type LoadProfile, type LoadProgress } from "./loading.ts";
import { EngineProcess } from "./process.ts";
import path from "node:path";
import { freePort, sleep, writeAtomic } from "./util.ts";
import { t } from "./i18n.ts";

export type Status = "idle" | "loading" | "ready" | "stopping" | "error";
export interface EngineState {
  status: Status;
  model: string | null;
  backend: string | null;
  progress: number | null;
  /** While loading: phase, weights in place and estimated time left, refreshed every second. */
  load: LoadProgress | null;
  error: string | null;
  /** Something the user should know about the loaded model. */
  warning: string | null;
  since: number;
  inFlight: number;
  waiting: number;
}

export interface Prepared { model: Model; backend: Backend; binary: string; launch(port: number): Launch }
export interface Lease { baseUrl: string; model: Model; backend: Backend; signal: AbortSignal; release(): void }

export interface EngineDeps {
  /** Check everything that can be checked before the running model is touched. Throws UserError. */
  prepare(id: string): Promise<Prepared>;
  /** Check free memory once the previous model is gone. Throws, or returns a warning. */
  checkMemory(p: Prepared): Promise<string | null>;
  pidFile: string;
  onChange(): void;
  lastLoad?(model: Model): LoadProfile | undefined;
  /** What may help when the engine refuses a model. */
  advice?(p: Prepared): string;
  saveLoad?(model: Model, profile: LoadProfile): void;
  loadTimeoutMs?: number;
  graceMs?: number;
}

interface Ticket { id: string; grant(l: Lease): void; reject(e: Error): void; done: boolean }
interface Running { prepared: Prepared; process: EngineProcess; baseUrl: string; dead: AbortController }

/**
 * Owns the one engine process. Requests queue in order: those for the loaded model run together, and one for
 * another model waits for the running requests, then swaps. A steady stream for one model cannot starve another.
 */
export class Engine {
  state: EngineState = { status: "idle", model: null, backend: null, progress: null, load: null, error: null, warning: null, since: Date.now(), inFlight: 0, waiting: 0 };
  metrics: Metrics = NO_METRICS;
  readonly logs: string[] = [];
  lastUsed = Date.now();
  private readonly deps: EngineDeps;
  private running: Running | null = null;
  private queue: Ticket[] = [];
  private pumping = false;
  private closed = false;
  private abortLoad: AbortController | null = null;
  /** An engine on its way out. Nothing starts, and Quarry does not quit, until it is gone. */
  private stopping: Promise<void> | null = null;

  constructor(deps: EngineDeps) { this.deps = deps; }

  /** Where the engine in use is, so that nobody deletes it. */
  get program(): string | undefined { return this.running?.prepared.binary; }
  /** A model is being loaded or changed: its engine may be chosen but not started yet. */
  get changing(): boolean { return this.pumping; }
  get pid(): number | undefined { return this.running?.process.pid; }

  private set(p: Partial<EngineState>) {
    if (p.status && p.status !== this.state.status) p.since = Date.now();
    this.state = { ...this.state, ...p, waiting: this.queue.length };
    this.deps.onChange();
  }

  log(line: string) {
    this.logs.push(line.slice(0, 4000));
    if (this.logs.length > 600) this.logs.splice(0, this.logs.length - 500);
  }

  acquire(id: string, signal?: AbortSignal): Promise<Lease> {
    return new Promise((resolve, reject) => {
      if (this.closed) return reject(new UserError(t`Quarry is closing.`, 503));
      if (signal?.aborted) return reject(new UserError(t`Request cancelled.`, 499));
      const ticket: Ticket = { id, done: false, grant: resolve, reject };
      signal?.addEventListener("abort", () => {
        if (ticket.done) return;
        this.settle(ticket, () => reject(new UserError(t`Request cancelled.`, 499)));
        void this.pump(); // it may have been holding back requests for the loaded model
      }, { once: true });
      this.queue.push(ticket);
      this.set({});
      void this.pump();
    });
  }

  /** Load a model without sending a request. */
  async load(id: string): Promise<void> { (await this.acquire(id)).release(); }

  private settle(t: Ticket, f: () => void) {
    t.done = true;
    this.queue = this.queue.filter((q) => q !== t);
    f();
    this.set({});
  }

  private async pump(): Promise<void> {
    if (this.pumping) return;
    this.pumping = true;
    try {
      for (let t = this.queue[0]; t && !this.closed; t = this.queue[0]) {
        const r = this.running;
        if (r && this.state.status === "ready" && r.prepared.model.id === t.id) {
          const ticket = t;
          this.settle(ticket, () => ticket.grant(this.lease(r)));
          continue;
        }
        if (this.state.inFlight > 0) return; // the last release pumps again
        const id = t.id;
        try { await this.swap(id); }
        catch (e) {
          // Everyone waiting for this model gets the reason; nobody retries in a loop.
          for (const q of this.queue.filter((q) => q.id === id)) this.settle(q, () => q.reject(e as Error));
        }
      }
    } finally { this.pumping = false; }
  }

  private lease(r: Running): Lease {
    let open = true;
    this.lastUsed = Date.now();
    this.state.inFlight++;
    return {
      baseUrl: r.baseUrl, model: r.prepared.model, backend: r.prepared.backend, signal: r.dead.signal,
      release: () => {
        if (!open) return;
        open = false;
        this.lastUsed = Date.now();
        this.set({ inFlight: this.state.inFlight - 1 });
        void this.pump();
      },
    };
  }

  private async swap(id: string): Promise<void> {
    const prepared = await this.deps.prepare(id); // the current model keeps running if this throws
    if (!this.queue.some((t) => t.id === id)) return; // everyone who asked has left
    await this.stopRunning();
    if (this.closed) throw new UserError(t`Quarry is closing.`, 503);
    const { model, backend } = prepared;
    this.metrics = NO_METRICS;
    this.logs.length = 0;
    const abort = this.abortLoad = new AbortController();
    const tracker = new LoadTracker(Date.now(), this.deps.lastLoad?.(model));
    const publish = () => { const load = tracker.snapshot(Date.now()); this.set({ load, progress: load.progress }); };
    this.set({ status: "loading", model: model.id, backend: backend.id, progress: null, load: tracker.snapshot(Date.now()), error: null, warning: null });
    const tick = setInterval(publish, 1000);
    const watch = new AbortController();
    let proc: EngineProcess | null = null;
    try {
      const warning = await this.deps.checkMemory(prepared);
      const port = await freePort();
      if (abort.signal.aborted) throw new UserError(t`Loading cancelled.`, 503);
      let launch = prepared.launch(port);
      if (launch.config) {
        const file = path.join(path.dirname(this.deps.pidFile), "engine-config.json");
        await writeAtomic(file, launch.config.text);
        launch = { ...launch, args: [...launch.args, launch.config.flag, file] };
      }
      this.log(`$ ${[launch.command, ...launch.args].join(" ")}`);
      const p = proc = new EngineProcess(launch, port, this.deps.pidFile, (l) => this.log(l));
      const r: Running = this.running = { prepared, process: p, baseUrl: `http://127.0.0.1:${port}`, dead: new AbortController() };
      void p.exited.then(() => this.onExit(r));
      void backend.watchLoad?.(r.baseUrl, watch.signal, (v) => tracker.sample(Date.now(), v)).catch(() => {});
      const deadline = Date.now() + (this.deps.loadTimeoutMs ?? 30 * 60_000);
      for (;;) {
        if (abort.signal.aborted) throw new UserError(t`Loading cancelled.`, 503);
        if (p.exitText) throw new UserError(t`${backend.name} did not load ${model.name}: ${p.exitText}.${this.lastError() + (this.deps.advice?.(prepared) ?? "")}`, 503);
        const h = await backend.health(r.baseUrl).catch((): Health => ({ ready: false }));
        if (h.ready && !p.exitText && !abort.signal.aborted) break;
        tracker.sample(Date.now(), h.progress, h.loadedGiB);
        if (Date.now() > deadline) throw new UserError(t`${model.name} took too long to get ready.`, 504);
        await sleep(150);
      }
      this.deps.saveLoad?.(model, tracker.finish(Date.now()));
      this.set({ status: "ready", progress: null, load: null, warning });
      this.lastUsed = Date.now();
    } catch (e) {
      const r = this.running;
      this.running = null;
      try { await proc?.stop(this.deps.graceMs); }
      catch (stuck) { this.running = r; this.set({ status: "error", model: model.id, progress: null, load: null, error: (stuck as Error).message }); throw stuck; }
      this.set({ status: abort.signal.aborted ? "idle" : "error", model: abort.signal.aborted ? null : model.id, progress: null, load: null, error: abort.signal.aborted ? null : (e as Error).message });
      throw e;
    } finally { clearInterval(tick); watch.abort(); this.abortLoad = null; }
  }

  /** The engine's own words about a failure, when it said any. */
  private lastError(): string {
    const line = this.logs.slice(1).findLast((l) => /error|failed|fatal|cannot|unable|out of memory|refus/i.test(l)) ?? this.logs.slice(1).at(-1);
    return line ? ` ${line.trim().slice(0, 300)}` : "";
  }

  private onExit(r: Running) {
    r.dead.abort(new Error(t`The engine stopped.`));
    if (this.running !== r || this.state.status !== "ready") return;
    this.running = null;
    // Children the engine may have left: they still hold memory, so the next load waits for them.
    const cleanup = this.stopping = r.process.stop(0).catch((e) => this.log(`[quarry] ${e.message}`)).finally(() => { if (this.stopping === cleanup) this.stopping = null; });
    this.set({ status: "error", error: t`${r.prepared.backend.name} stopped while in use: ${r.process.exitText}.${this.lastError()}` });
    void this.pump();
  }

  private async stopRunning(): Promise<void> {
    while (this.stopping) await this.stopping.catch(() => {});
    const r = this.running;
    if (!r) return;
    this.set({ status: "stopping" });
    this.running = null;
    const stop = this.stopping = r.process.stop(this.deps.graceMs);
    try { await stop; }
    catch (e) { this.running = r; this.set({ status: "error", error: (e as Error).message }); throw e; } // still there: the next attempt tries again
    finally { if (this.stopping === stop) this.stopping = null; }
  }

  /** Free the memory. With requests running it refuses, unless forced. */
  async unload(force = false): Promise<void> {
    if (this.state.inFlight > 0 && !force) throw new UserError(t`The model is answering. Wait for it to finish, or force the unload.`, 409);
    if (this.abortLoad) { this.abortLoad.abort(); while (this.abortLoad) await sleep(20); return; }
    if (this.pumping) throw new UserError(t`The model is being changed.`, 409);
    this.pumping = true;
    try {
      await this.stopRunning();
      this.metrics = NO_METRICS;
      this.set({ status: "idle", model: null, backend: null, error: null, warning: null, progress: null });
    } finally { this.pumping = false; }
    void this.pump();
  }

  async close(): Promise<void> {
    this.closed = true;
    this.abortLoad?.abort();
    for (const w of [...this.queue]) this.settle(w, () => w.reject(new UserError(t`Quarry is closing.`, 503)));
    while (this.abortLoad) await sleep(20);
    await this.stopRunning().catch(() => {});
    this.set({ status: "idle", model: null, backend: null });
  }

  async refreshMetrics(): Promise<void> {
    const r = this.running;
    if (!r || this.state.status !== "ready" || !r.prepared.backend.readMetrics) return;
    const m = await r.prepared.backend.readMetrics(r.baseUrl).catch(() => null);
    // What the last reply did stays true; what the engine is doing now is unknown if it does not say.
    if (this.running === r) this.metrics = m ? { ...NO_METRICS, ...m } : { ...this.metrics, live: null };
  }

  /** Metrics found in a reply, for engines without a metrics endpoint. */
  reportMetrics(lease: Lease, m: Partial<Metrics>) {
    if (this.running?.baseUrl === lease.baseUrl && !lease.backend.readMetrics) { this.metrics = { ...NO_METRICS, ...m }; this.deps.onChange(); }
  }
}
