import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { digest, fetchVerified, present, sizeOf } from "./fetch-file.ts";
import type { Hub, HubFile } from "./hub.ts";
import type { SetId } from "./sets.ts";
import { UserError } from "./types.ts";
import { writeAtomic } from "./util.ts";
import { decimal, t } from "./i18n.ts";

type Status = "queued" | "downloading" | "verifying" | "paused" | "error" | "done";
/** A file of another repository says which. */
export interface WantedFile extends HubFile { repo?: string; rev?: string }
interface Saved { id: string; repo: string; rev: string; name: string; dir: string; files: WantedFile[]; /** The ready-made set it makes up. */ set?: SetId; status: Status; error: string | null }
export interface Download { id: string; set: SetId | null; repo: string; name: string; dir: string; status: Status; error: string | null; doneBytes: number; totalBytes: number; rate: number | null; etaMs: number | null }

const SPARE = 1 << 30;

/** One download at a time. It can stop at any moment and go on later from the same byte; a file gets its real name only once its checksum is right. */
export class Downloads {
  stallMs = 60_000;
  retryMs = 2000;
  private items: Saved[] = [];
  private done = new Map<string, number>();
  private samples: { at: number; bytes: number }[] = [];
  private active: { id: string; abort: AbortController; work: Promise<void> } | null = null;
  private closed = false;
  private writing: Promise<void> = Promise.resolve();
  private readonly file: string;
  private readonly hub: Hub;
  private readonly changed: () => void;
  private readonly finished: (d: { set?: SetId; dir: string }) => Promise<unknown>;

  constructor(home: string, hub: Hub, changed: () => void, finished: (d: { set?: SetId; dir: string }) => Promise<unknown>) { this.file = path.join(home, "downloads.json"); this.hub = hub; this.changed = changed; this.finished = finished; }

  /** Take up what was left unfinished. */
  async start(): Promise<void> {
    const saved = await fs.readFile(this.file, "utf8").then(JSON.parse).catch(() => null);
    if (Array.isArray(saved)) this.items = saved.filter((i) => i && typeof i.id === "string" && typeof i.dir === "string" && Array.isArray(i.files) && i.status !== "done").map((i) => ({ ...i, status: i.status === "paused" || i.status === "error" ? i.status : "queued" }));
    for (const i of this.items) this.done.set(i.id, (await Promise.all(i.files.map(async (f) => Math.min(f.size, Math.max(await sizeOf(this.target(i, f)), await sizeOf(this.part(i, f)), 0))))).reduce((a, b) => a + b, 0));
    this.pump();
  }

  list(): Download[] {
    return this.items.map((i) => {
      const total = i.files.reduce((a, f) => a + f.size, 0), done = this.done.get(i.id) ?? 0, on = i.status === "downloading" && this.active?.id === i.id;
      const a = this.samples[0], b = this.samples.at(-1), rate = on && a && b && b.at - a.at >= 2000 ? ((b.bytes - a.bytes) / (b.at - a.at)) * 1000 : null;
      return { id: i.id, set: i.set ?? null, repo: i.repo, name: i.name, dir: i.dir, status: i.status, error: i.error, doneBytes: done, totalBytes: total, rate, etaMs: rate ? Math.round(((total - done) / rate) * 1000) : null };
    });
  }

  async add(repo: string, rev: string, name: string, files: WantedFile[], root: string, set?: { id: SetId; folder: string }): Promise<string> {
    const dir = path.join(root, set?.folder ?? repo.split("/")[1]!), item: Saved = { id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, repo, rev, name, dir, files, ...(set ? { set: set.id } : {}), status: "queued", error: null };
    // Names come from a public site: none may leave the folder or hide in it.
    for (const f of files) if (!f.path.split("/").every((p) => p && !p.startsWith(".") && !/[\\:*?"<>|\0-\x1f]/.test(p))) throw new UserError(t`Invalid file name: ${f.path}`);
    const mine = new Set(files.map((f) => this.target(item, f)));
    if (this.items.some((i) => i.status !== "done" && i.files.some((f) => mine.has(this.target(i, f))))) throw new UserError(t`This model is already being downloaded.`, 409);
    await this.space(item);
    this.items = this.items.filter((i) => i.status !== "done");
    this.items.push(item);
    await this.save();
    this.pump();
    return item.id;
  }

  async act(id: string, action: unknown): Promise<void> {
    const i = this.items.find((x) => x.id === id);
    if (!i) throw new UserError(t`Download not found.`, 404);
    if (action === "resume") { if (i.status === "paused" || i.status === "error") { i.status = "queued"; i.error = null; } }
    else if (action === "pause" || action === "cancel") {
      if (i.status !== "done") i.status = "paused";
      if (this.active?.id === id) { this.active.abort.abort(); await this.active.work; }
      if (action === "cancel") {
        this.items = this.items.filter((x) => x !== i);
        this.done.delete(id);
        if (i.status !== "done") for (const f of i.files) {
          await fs.rm(this.part(i, f), { force: true });
          for (let d = path.dirname(this.target(i, f)); d.startsWith(i.dir); d = path.dirname(d)) if (!(await fs.rmdir(d).then(() => true, () => false))) break; // only empty folders go
        }
      }
    } else throw new UserError(t`Unknown action.`);
    await this.save();
    this.pump();
  }

  async close(): Promise<void> { this.closed = true; this.active?.abort.abort(); await this.active?.work; await this.writing; }

  private target = (i: Saved, f: HubFile) => path.join(i.dir, ...f.path.split("/"));
  /** The checksum in the name keeps parts of different versions from ever being joined. */
  private part = (i: Saved, f: HubFile) => `${this.target(i, f)}.${f.sha256.slice(0, 12)}.part`;

  private save(): Promise<void> {
    this.changed();
    return this.writing = this.writing.catch(() => {}).then(() => writeAtomic(this.file, JSON.stringify(this.items, null, 1) + "\n"));
  }

  private pump(): void {
    if (this.active || this.closed) return;
    const i = this.items.find((x) => x.status === "queued");
    if (!i) return;
    const abort = new AbortController();
    i.status = "downloading";
    this.samples = [];
    const tick = setInterval(() => { this.samples.push({ at: Date.now(), bytes: this.done.get(i.id) ?? 0 }); if (this.samples.length > 15) this.samples.shift(); this.changed(); }, 1000);
    const work = this.run(i, abort.signal).then(() => { i.status = "done"; }, (e) => {
      if (this.closed) i.status = "queued"; else if (!abort.signal.aborted) { i.status = "error"; i.error = (e as NodeJS.ErrnoException).code === "ENOSPC" ? t`The disk is full. Free some space and resume.` : (e as Error).message; }
    }).then(async () => {
      clearInterval(tick);
      this.active = null;
      await this.save().catch(() => {});
      if (i.status === "done") await this.finished(i).catch((e) => { i.status = "error"; i.error = (e as Error).message; });
      this.pump();
    });
    this.active = { id: i.id, abort, work };
    this.changed();
  }

  private async space(i: Saved): Promise<void> {
    let at = i.dir;
    while (!(await present(at)) && path.dirname(at) !== at) at = path.dirname(at);
    const s = await fs.statfs(at), free = s.bavail * s.bsize;
    let need = 0;
    for (const f of i.files) if (!(await present(this.target(i, f)))) need += f.size - Math.max(0, await sizeOf(this.part(i, f)));
    const gib = (n: number) => decimal(n / 2 ** 30);
    if (need + SPARE > free) throw new UserError(t`Not enough space: ${gib(need)} GiB are needed and the disk has ${gib(free)} left.`, 507);
  }

  private async run(i: Saved, signal: AbortSignal): Promise<void> {
    await this.space(i);
    let before = 0;
    const ready: WantedFile[] = [];
    for (const f of i.files) {
      const target = this.target(i, f), at = (n: number) => this.done.set(i.id, before + n);
      if (await present(target)) {
        i.status = "verifying"; this.changed();
        const h = createHash("sha256");
        if (await sizeOf(target) !== f.size || (await digest(target, h, signal, at), h.digest("hex")) !== f.sha256) throw new UserError(t`A different file is already there: ${target}. Quarry does not overwrite it.`, 409);
        i.status = "downloading";
      } else { await this.fetch(i, f, signal, at); ready.push(f); }
      before += f.size;
      at(0);
    }
    // All parts at once: half a model never shows up in the list.
    for (const f of ready) await fs.rename(this.part(i, f), this.target(i, f));
  }

  private async fetch(i: Saved, f: WantedFile, signal: AbortSignal, at: (n: number) => void): Promise<void> {
    await fetchVerified({
      url: this.hub.fileUrl(f.repo ?? i.repo, f.rev ?? i.rev, f.path), headers: this.hub.headers(), site: "Hugging Face", refused: (status) => this.hub.explain(status, f.repo ?? i.repo),
      part: this.part(i, f), size: f.size, sha256: f.sha256, name: path.basename(f.path), signal, at, stallMs: this.stallMs, retryMs: this.retryMs,
      checking: (on) => { i.status = on ? "verifying" : "downloading"; this.changed(); },
    });
  }
}
