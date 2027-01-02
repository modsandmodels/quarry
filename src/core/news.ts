import { promises as fs } from "node:fs";
import path from "node:path";
import pkg from "../../package.json" with { type: "json" };
import { fetchVerified } from "./fetch-file.ts";
import type { GitHub } from "./github.ts";
import { t } from "./i18n.ts";
import type { Asset } from "./packages.ts";
import { UserError } from "./types.ts";
import { isFile } from "./util.ts";
import { VERSION } from "./version.ts";

export interface News { version: string; at: string; notes: string; url: string }
const parts = (v: string) => v.replace(/^v/, "").split(".").map(Number);
/** Whether version a comes after version b. */
export const newer = (a: string, b: string): boolean => {
  const x = parts(a), y = parts(b);
  if (x.length !== 3 || x.some((n) => !Number.isInteger(n))) return false;
  const i = x.findIndex((n, k) => n !== y[k]);
  return i >= 0 && x[i]! > (y[i] ?? 0);
};

/** The copy of Quarry that is running, where it can be replaced. */
export interface Copy {
  /** The file of a release this copy is updated from. */
  file(version: string): string;
  /** Put the new version in place, or make it ready for the restart. */
  place(file: string): Promise<void>;
  /** Close Quarry and open the new version. */
  restart(): void;
}

export interface Update { version: string; status: "downloading" | "ready" | "error"; progress: number; error: string | null }

/** Tells of a new Quarry. It downloads and installs only when asked, and restarts only when asked again. */
export class Newspaper {
  found: News | null = null;
  repo: string = pkg.repository;
  update: Update | null = null;
  /** Null where Quarry cannot replace itself: an unpacked archive, or a folder only an administrator can write in. */
  copy: Copy | null = null;
  private assets: Asset[] = [];
  private abort: AbortController | null = null;
  private work: Promise<void> = Promise.resolve();
  private readonly github: GitHub;
  private readonly dir: string;
  private readonly changed: () => void;
  constructor(github: GitHub, home: string, changed: () => void) { this.github = github; this.dir = path.join(home, "update"); this.changed = changed; }

  async check(): Promise<void> {
    const list = await this.github.releases(this.repo, true).catch((e) => { if (e.status === 404) return []; throw e; });
    const r = list.find((x) => !x.trial && newer(x.tag, VERSION));
    this.found = r ? { version: r.tag.replace(/^v/, ""), at: r.at, notes: r.notes, url: r.url } : null;
    this.assets = r?.assets ?? [];
    if (this.abort) return;
    if (this.update && this.update.version !== this.found?.version) this.update = null;
    const keep = this.asset()?.name;
    await this.sweep((f) => f === keep, 0);
  }

  /** Throw away what updates left behind. At the start, a half-finished file of a newer version is kept: it goes on from there. */
  async sweep(keep = (f: string) => newer(/^Quarry-([\d.]+)-/.exec(f)?.[1] ?? "", VERSION), maxRetries = 8): Promise<void> {
    // The installer that has just opened this version is still closing: Windows does not let go of its file at once.
    for (const f of await fs.readdir(this.dir).catch(() => [])) if (!keep(f)) await fs.rm(path.join(this.dir, f), { recursive: true, force: true, maxRetries, retryDelay: 500 }).catch(() => {});
  }

  /** Only a file with a SHA-256 to check it against is ever run. */
  private asset(): (Asset & { sha256: string }) | null {
    const name = this.found && this.copy?.file(this.found.version), a = this.assets.find((x) => x.name === name);
    return a?.sha256 ? a as Asset & { sha256: string } : null;
  }
  get possible(): boolean { return this.asset() !== null; }

  /** Starts, and answers at once: `update` follows it. */
  install(): void {
    const a = this.asset(), copy = this.copy;
    if (!a || !copy) throw new UserError(this.found ? t`This copy of Quarry cannot update itself: download the new version.` : t`There is no new version of Quarry.`, 409);
    if (this.abort || this.update?.status === "ready") return;
    const abort = this.abort = new AbortController(), u: Update = this.update = { version: this.found!.version, status: "downloading", progress: 0, error: null }, part = path.join(this.dir, a.name);
    this.changed();
    this.work = (async () => {
      try {
        await fetchVerified({
          url: a.url, headers: { "user-agent": "quarry" }, site: "GitHub", refused: (s) => this.github.explain(s), part, size: a.size, sha256: a.sha256, name: a.name, signal: abort.signal,
          at: (n) => { const p = Math.floor(n / a.size * 100) / 100; if (p !== u.progress) { u.progress = p; this.changed(); } },
        });
        abort.signal.throwIfAborted();
        await copy.place(part);
        u.status = "ready";
      } catch (e) {
        if (abort.signal.aborted) this.update = null;
        else { u.status = "error"; u.error = e instanceof UserError ? e.message : t`Quarry could not be updated: ${(e as Error).message}`; }
      } finally { this.abort = null; this.changed(); }
    })();
  }
  cancel(): void { this.abort?.abort(); }
  async close(): Promise<void> { this.cancel(); await this.work; }

  restart(): void {
    if (this.update?.status !== "ready" || !this.copy) throw new UserError(t`There is no update waiting for a restart.`, 409);
    this.copy.restart();
  }
}

/** Whether new files can be written here. Asking the system is not enough: on Windows it does not look at permissions. */
async function writable(dir: string): Promise<boolean> {
  const probe = path.join(dir, `.quarry-${process.pid}`);
  try { await fs.writeFile(probe, ""); await fs.rm(probe); return true; } catch { return false; }
}

/** An AppImage is one file, and the running one can be replaced: the next start opens the new version. */
export async function appImage(file: string, restart: () => void): Promise<Copy | null> {
  const target = await fs.realpath(file).catch(() => null);
  if (!target || process.arch !== "x64" || !await writable(path.dirname(target))) return null;
  return {
    file: (v) => `Quarry-${v}-linux-x86_64.AppImage`, restart,
    async place(from) {
      const next = `${target}.new`;
      try {
        await fs.copyFile(from, next);
        await fs.chmod(next, 0o755);
        const f = await fs.open(next, "r+"); try { await f.sync(); } finally { await f.close(); }
        await fs.rename(next, target);
      } catch (e) { await fs.rm(next, { force: true }); throw e; }
      await fs.rm(from, { force: true });
    },
  };
}

/** On Windows a running program cannot be replaced: the installer does it between closing Quarry and opening it again. */
export async function installer(program: string, restart: (setup: string) => void): Promise<Copy | null> {
  const dir = path.dirname(program);
  let setup = "";
  if (process.arch !== "x64" || !await isFile(path.join(dir, "Uninstall Quarry.exe")) || !await writable(dir)) return null;
  return { file: (v) => `Quarry-${v}-win-x64.exe`, place: async (f) => { setup = f; }, restart: () => restart(setup) };
}
