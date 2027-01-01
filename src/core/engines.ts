import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fromManifest } from "./backends/manifest.ts";
import { builtin } from "./backends/index.ts";
import { exe } from "./backends/shared.ts";
import { fetchVerified, present } from "./fetch-file.ts";
import { type Commit, GitHub, type Release, repoOf } from "./github.ts";
import { decimal, t } from "./i18n.ts";
import { type Accel, type Asset, type Hardware, type Package, packagesFor, rankOf } from "./packages.ts";
import { newer } from "./news.ts";
import type { Quarry } from "./quarry.ts";
import { type Backend, UserError } from "./types.ts";
import { contained, unpack } from "./unpack.ts";
import { configHome, isExecutable, isWindows, run, which } from "./util.ts";

/** What Quarry itself put in place, as opposed to an engine the user installed and pointed at. */
export interface Installed { repo: string; tag: string; at: string; variant: string; kind: Accel; dir: string; /** Built here from the sources, at this commit. */ commit?: string }
export interface Job { id: string; tag: string; phase: "download" | "check" | "unpack" | "python" | "source" | "build"; doneBytes: number; totalBytes: number; rate: number | null; etaMs: number | null; since: number }
export interface Offer extends Omit<Release, "assets"> { packages: Omit<Package, "url" | "sha256" | "extra">[] }
export interface Offers {
  repo: string; url: string; installed: Omit<Installed, "dir"> | null;
  /** Those with something for this computer, newest first. */
  releases: Offer[];
  /** What to install unless told otherwise. */
  best: { tag: string; package: string } | null;
  /** Building from the sources, for projects that publish nothing for this computer: the latest changes, and what is missing to do it. */
  source: { commits: Commit[]; missing: string[]; with: string } | null;
  /** What else has to be downloaded for it to work. */
  extras: { name: string; size: number; license: string | null }[];
}
/** Something an engine needs that its package leaves out. `folder` is where it goes under "tools". */
interface Extra extends Asset { title: string; site: string; folder: string; license: string | null }

const DAY = 24 * 3600_000, SPARE = 1 << 30;
/** Put in every folder made here. Without it a folder is somebody else's, and is never deleted. */
const MARK = ".quarry-engine";
/** What NVIDIA publishes for each system. Quarry downloads it from NVIDIA only when the computer has none. */
const CUBLAS = { name: "cuBLAS 13", license: "https://docs.nvidia.com/cuda/eula/index.html", release: (hw: Hardware) => (hw.os === "windows" && hw.arch === "arm64" ? "13.5.0" : "13.0.2"), file: isWindows ? "cublas64_13.dll" : "libcublas.so.13" };
/** Folders of ours beside the engines, and two words that have an address of their own in the API. */
const TAKEN = ["downloads", "sources", "tools", "check", "cancel"];
const inside = (dir: string, root: string) => path.resolve(dir).startsWith(path.resolve(root) + path.sep);

/** Engines from GitHub: installed, updated and removed by Quarry. One at a time, each in a folder of its own. */
export class Engines {
  readonly github = new GitHub();
  job: Job | null = null;
  /** How the last one ended. */
  last: { n: number; id: string; tag: string; error: string | null } | null = null;
  updates: Record<string, { tag: string; at: string }> = {};
  checking = false;
  /** How long a new engine may take to say its version. */
  patienceMs = 30_000;
  /** Where NVIDIA publishes its libraries. */
  redist = "https://developer.download.nvidia.com/compute/cuda/redist";
  /** Where they are kept. */
  readonly root: string;
  private readonly q: Quarry;
  private abort: AbortController | null = null;
  private work: Promise<unknown> = Promise.resolve();
  private samples: { at: number; bytes: number }[] = [];
  private count = 0;
  /** Adding, removing and cleaning up, one after the other. */
  private line: Promise<unknown> = Promise.resolve();
  private removing = 0;
  private timer: NodeJS.Timeout | undefined;
  constructor(q: Quarry) {
    this.q = q;
    const home = q.home, usual = home === configHome() && !process.env.QUARRY_HOME;
    this.root = path.join(!usual || process.platform === "darwin" ? home : isWindows ? path.join(process.env.LOCALAPPDATA ?? home, "Quarry") : path.join(process.env.XDG_DATA_HOME ?? path.join(os.homedir(), ".local", "share"), "quarry"), "engines");
  }

  installed(id: string): Installed | null { return this.q.store.config.backends[id]?.installed ?? null; }

  /** Look for news once a day, unless told not to. */
  start(): void {
    void this.sweep();
    const look = () => { if (this.q.store.config.updates) void this.check().catch(() => {}); };
    const first = setTimeout(look, 15_000);
    this.timer = setInterval(look, DAY);
    first.unref(); this.timer.unref();
  }
  async close(): Promise<void> { clearInterval(this.timer); this.abort?.abort(); await this.work; await this.line; }

  private alone<T>(f: () => Promise<T>): Promise<T> { const next = this.line.then(f); this.line = next.catch(() => {}); return next; }

  private backend(id: string): Backend & { repo: string } {
    const b = this.q.backend(id);
    if (!b) throw new UserError(t`Unknown engine.`, 404);
    if (!b.repo) throw new UserError(t`Quarry cannot install ${b.name}: follow the instructions on its website.`, 409);
    return b as Backend & { repo: string };
  }

  async hardware(): Promise<Hardware> {
    await this.q.fresh();
    const { gpus } = this.q.system, driver = await run("nvidia-smi", ["--query-gpu=driver_version", "--format=csv,noheader"], 2500);
    return { os: isWindows ? "windows" : process.platform === "darwin" ? "macos" : "linux", arch: process.arch, nvidia: Number.parseInt(driver ?? "", 10) || null, gpu: gpus.length > 0 };
  }

  private async read(b: Backend & { repo: string }, fresh = false): Promise<{ releases: (Release & { packages: Package[] })[]; best: { release: Release; pack: Package } | null }> {
    const hw = await this.hardware(), all = (await this.github.releases(b.repo, fresh)).map((r) => ({ ...r, packages: packagesFor(r.assets, hw, b.prefer) })).filter((r) => r.packages.length);
    const mine = this.installed(b.id), steady = all.filter((r) => !r.trial), pool = steady.length ? steady : all;
    // A release just out may still be missing some of its files: prefer the newest one that has the right kind.
    const usual = pool.slice(0, 5).map((r) => r.packages[0]!).sort((x, y) => rankOf(x, hw, b.prefer) - rankOf(y, hw, b.prefer))[0];
    const kind = mine && !mine.commit && pool.some((r) => r.packages.some((p) => p.kind === mine.kind)) ? mine.kind : usual?.kind;
    for (const release of pool) { const pack = release.packages.find((p) => p.kind === kind); if (pack) return { releases: all, best: { release, pack } }; }
    return { releases: all, best: null };
  }

  async offers(id: string): Promise<Offers> {
    const b = this.backend(id), { releases, best } = await this.read(b), mine = this.installed(id);
    let source: Offers["source"] = null;
    if (b.build && (!releases.length || mine?.commit)) {
      const { branch } = await this.github.repo(b.repo), tools = await this.tools(b);
      source = { commits: await this.github.commits(b.repo, branch), missing: tools.missing, with: tools.label };
    }
    const { dir: _, ...shown } = mine ?? { dir: "" };
    return {
      repo: b.repo, url: `https://github.com/${b.repo}`, installed: mine && shown as Omit<Installed, "dir">, source, best: best && { tag: best.release.tag, package: best.pack.name },
      extras: (await this.extras(b).catch(() => [])).map(({ title, size, license }) => ({ name: title, size, license })),
      releases: releases.map(({ assets: _a, packages, ...r }) => ({ ...r, packages: packages.map(({ url: _u, sha256: _s, extra, ...p }) => ({ ...p, size: p.size + (extra?.size ?? 0) })) })),
    };
  }

  /** Whether there is something newer than what Quarry installed. */
  async check(): Promise<void> {
    if (this.checking) return;
    this.checking = true; this.q.changed();
    const found: typeof this.updates = {};
    let failed: unknown;
    try {
      for (const b of this.q.backends) {
        const mine = this.installed(b.id);
        if (!b.repo) continue;
        try {
          if (!mine) { // a copy of the user's: only said, never replaced, and only where the numbers can be compared
            const d = this.q.detections[b.id], own = /^v?(\d+\.\d+\.\d+)$/.exec(d?.installed ? d.version ?? "" : "")?.[1];
            if (!own) continue;
            const { best } = await this.read(b as Backend & { repo: string }, true);
            if (best && newer(best.release.tag, own)) found[b.id] = { tag: best.release.tag, at: best.release.at };
          } else if (mine.commit) {
            const c = (await this.github.commits(b.repo, (await this.github.repo(b.repo)).branch, true))[0];
            if (c && c.sha !== mine.commit) found[b.id] = { tag: c.sha.slice(0, 7), at: c.at };
          } else {
            const { best } = await this.read(b as Backend & { repo: string }, true);
            if (best && best.release.tag !== mine.tag && best.release.at > mine.at) found[b.id] = { tag: best.release.tag, at: best.release.at };
          }
        } catch (e) { failed = e; if (this.updates[b.id]) found[b.id] = this.updates[b.id]!; }
      }
      await this.q.news.check().catch((e) => { failed ??= e; });
    } finally { this.updates = found; this.checking = false; this.q.changed(); }
    if (failed) throw failed;
  }

  /** Starts, and goes on by itself: see `job` and `last`. */
  async install(id: string, want: { tag?: unknown; package?: unknown; source?: unknown } = {}): Promise<void> {
    if (this.job || this.removing) throw new UserError(t`Another engine is being installed.`, 409);
    const b = this.backend(id), mine = this.installed(id), abort = new AbortController();
    this.job = { id, tag: "", phase: "check", doneBytes: 0, totalBytes: 0, rate: null, etaMs: null, since: Date.now() };
    this.abort = abort; this.q.changed();
    let go: () => Promise<Installed>;
    try {
      const { releases, best } = await this.read(b);
      if (want.source || (want.tag === undefined && ((mine?.commit && b.build) || !best))) {
        if (!b.build) throw new UserError(t`${b.name} publishes nothing for this computer.`, 404);
        const { missing } = await this.tools(b);
        if (missing.length) throw new UserError(t`To build ${b.name} from its sources, install first: ${missing.join(", ")}.`, 424);
        // The version that was shown is the one that gets built, whatever has been added since.
        const shown = typeof want.source === "string" ? want.source : (await this.github.commits(b.repo, (await this.github.repo(b.repo)).branch))[0]?.sha;
        if (!shown || !/^[0-9a-f]{40}$/.test(shown)) throw new UserError(t`This version is not in the repository.`, 404);
        go = () => this.build(b, shown, abort.signal);
      } else {
        const release = want.tag === undefined ? best!.release : releases.find((r) => r.tag === want.tag), pack = want.package === undefined ? (want.tag === undefined ? best!.pack : releases.find((r) => r.tag === want.tag)?.packages[0]) : releases.find((r) => r.tag === release?.tag)?.packages.find((p) => p.name === want.package);
        if (!release || !pack) throw new UserError(t`This version is not in the repository.`, 404);
        const extras = await this.extras(b);
        await this.space((pack.size + (pack.extra?.size ?? 0) + extras.reduce((a, x) => a + x.size, 0)) * 4);
        go = () => this.fetch(b, release, pack, extras, abort.signal);
      }
    } catch (e) { this.job = null; this.q.changed(); throw e; }
    await this.line; // a clean-up still going would not know of the folder about to be made
    this.work = go().then(async (got) => {
      await this.q.store.update((c) => { abort.signal.throwIfAborted(); c.backends[id] = { path: got.dir, installed: got }; });
      delete this.updates[id];
      await this.q.refresh();
      return null;
    }).catch((e) => (abort.signal.aborted ? "" : (e as NodeJS.ErrnoException).code === "ENOSPC" ? t`The disk is full. Free some space and resume.` : (e as Error).message)).then(async (error) => {
      const tag = this.job!.tag;
      await this.sweep();
      this.job = null; this.abort = null;
      if (error !== "") this.last = { n: ++this.count, id, tag, error };
      this.q.changed();
    });
  }
  cancel(): void { this.abort?.abort(); }
  async settled(): Promise<void> { await this.work; }

  private set(p: Partial<Job>): void { this.job = { ...this.job!, ...p }; this.q.changed(); }

  private async space(need: number): Promise<void> {
    await fs.mkdir(this.root, { recursive: true });
    const s = await fs.statfs(this.root), free = s.bavail * s.bsize;
    if (need + SPARE > free) throw new UserError(t`Not enough space: ${decimal((need + SPARE) / 2 ** 30)} GiB are needed and the disk has ${decimal(free / 2 ** 30)} left.`, 507);
  }

  private async fetch(b: Backend & { repo: string }, r: Release, p: Package, extras: Extra[], signal: AbortSignal): Promise<Installed> {
    const parts: (Asset & { site?: string })[] = [p, ...(p.extra ? [p.extra] : []), ...extras], own = parts.length - extras.length, total = parts.reduce((a, x) => a + x.size, 0), tmp = path.join(this.root, "downloads");
    this.samples = [];
    this.set({ tag: r.tag, phase: "download", totalBytes: total });
    let before = 0, bytes = 0;
    const tick = setInterval(() => {
      this.samples.push({ at: Date.now(), bytes });
      if (this.samples.length > 15) this.samples.shift();
      const [a, z] = [this.samples[0]!, this.samples.at(-1)!], rate = z.at - a.at >= 2000 ? ((z.bytes - a.bytes) / (z.at - a.at)) * 1000 : null;
      if (this.job?.phase === "download") this.set({ doneBytes: bytes, rate, etaMs: rate ? Math.round(((total - bytes) / rate) * 1000) : null });
    }, 1000);
    const files: string[] = [];
    try {
      for (const x of parts) {
        const part = path.join(tmp, `${x.sha256?.slice(0, 40) ?? createHash("sha256").update(x.url).digest("hex").slice(0, 40)}.part`);
        if (!x.sha256) await fs.rm(part, { force: true }); // nothing tells whether what is there is this very file
        await fetchVerified({ url: x.url, headers: { "user-agent": "quarry" }, site: x.site ?? "GitHub", refused: (s) => (x.site ? new UserError(t`${x.site} answered with an error (${s}).`, 502) : this.github.explain(s)), part, size: x.size, sha256: x.sha256, name: x.name, signal, at: (n) => { bytes = before + n; } });
        files.push(part);
        before += x.size;
      }
    } finally { clearInterval(tick); }
    this.set({ phase: "unpack", doneBytes: total, rate: null, etaMs: null });
    const top = await this.folder(b.id, r.tag);
    await unpack(files[0]!, p.name, top, signal);
    const program = await this.program(top, b.program!);
    if (!program) throw new UserError(t`${p.name} does not contain ${b.program}.`, 422);
    const dir = path.dirname(program);
    if (p.extra) {
      // Shared libraries go beside the program, where it looks for them.
      const apart = path.join(top, ".libraries");
      await unpack(files[1]!, p.extra.name, apart, signal);
      for (const e of await fs.readdir(apart, { recursive: true, withFileTypes: true }))
        if (e.isSymbolicLink()) { // what it points at ends up beside it
          const to = path.basename(await fs.readlink(path.join(e.parentPath, e.name)));
          if (to !== e.name && !await present(path.join(dir, e.name))) await fs.symlink(to, path.join(dir, e.name));
        } else if (e.isFile() && !await present(path.join(dir, e.name))) await fs.rename(path.join(e.parentPath, e.name), path.join(dir, e.name));
      await fs.rm(apart, { recursive: true, force: true });
      await contained(top);
    }
    await this.starts(program, signal);
    for (const [i, x] of extras.entries()) await this.tool(x, files[own + i]!, signal);
    if (b.needs?.uv) await this.python(top, program, signal);
    for (const f of files) await fs.rm(f, { force: true });
    return { repo: b.repo, tag: r.tag, at: r.at, variant: p.variant, kind: p.kind, dir };
  }

  /** Beside the engines: programs and libraries that several versions share. */
  private get shared(): string { return path.join(this.root, "tools"); }

  /** The folder with the libraries Quarry downloaded, when it did. */
  async libraries(): Promise<string | undefined> {
    const dir = path.join(this.shared, "cublas");
    return await present(path.join(dir, CUBLAS.file)) ? dir : undefined;
  }

  /** uv, from the user or ours. */
  async uv(): Promise<string | null> {
    const own = path.join(this.shared, "uv", exe("uv"));
    return await which("uv") ?? (await isExecutable(own) ? own : null);
  }

  /** Whether the system itself finds cuBLAS. */
  async hasCublas(): Promise<boolean> {
    if (await this.libraries()) return true;
    const dirs = ((isWindows ? process.env.PATH : process.env.LD_LIBRARY_PATH) ?? "").split(path.delimiter).filter(Boolean);
    for (const d of dirs) if (await present(path.join(d, CUBLAS.file))) return true;
    return !isWindows && /libcublas\.so\.13\b/.test(await run("ldconfig", ["-p"]) ?? await run("/sbin/ldconfig", ["-p"]) ?? "");
  }

  /** What is missing on this computer for an engine to work. */
  private async extras(b: Backend): Promise<Extra[]> {
    const out: Extra[] = [], hw = await this.hardware();
    if (b.needs?.uv && !await this.uv()) {
      const want = `uv-${hw.arch === "arm64" ? "aarch64" : "x86_64"}-${hw.os === "windows" ? "pc-windows-msvc.zip" : hw.os === "macos" ? "apple-darwin.tar.gz" : "unknown-linux-gnu.tar.gz"}`;
      const a = (await this.github.releases("astral-sh/uv")).filter((r) => !r.trial).flatMap((r) => r.assets).find((x) => x.name === want);
      if (!a) throw new UserError(t`${b.name} needs uv, which publishes nothing for this computer.`, 424);
      out.push({ ...a, title: "uv", site: "GitHub", folder: "uv", license: null });
    }
    if (b.needs?.cublas && hw.os !== "macos" && !await this.hasCublas()) {
      const all: any = await fetch(`${this.redist}/redistrib_${CUBLAS.release(hw)}.json`, { signal: AbortSignal.timeout(15_000) }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
      const x = all?.libcublas?.[`${hw.os}-${hw.arch === "arm64" ? (hw.os === "linux" ? "sbsa" : "arm64") : "x86_64"}`], size = Number(x?.size);
      if (typeof x?.relative_path !== "string" || !/^[\w./-]+$/.test(x.relative_path) || x.relative_path.includes("..") || !/^[0-9a-f]{64}$/.test(x.sha256) || !Number.isSafeInteger(size)) throw new UserError(t`NVIDIA's site is not answering as expected: ${CUBLAS.name} is needed and could not be found.`, 502);
      out.push({ name: path.posix.basename(x.relative_path), url: `${this.redist}/${x.relative_path}`, size, sha256: x.sha256, title: CUBLAS.name, site: "NVIDIA", folder: "cublas", license: CUBLAS.license });
    }
    return out;
  }

  /** Keep the files of an extra that matter: the program, or the libraries with their links. */
  private async tool(x: Extra, file: string, signal: AbortSignal): Promise<void> {
    this.set({ phase: "unpack" });
    const apart = path.join(this.shared, `.new-${x.folder}`), made = path.join(apart, "ready"), dir = path.join(this.shared, x.folder);
    await fs.rm(apart, { recursive: true, force: true });
    try {
      await fs.mkdir(made, { recursive: true });
      await unpack(file, x.name, path.join(apart, "all"), signal);
      const mine = x.folder === "uv" ? (n: string) => n === exe("uv") : isWindows ? (n: string) => /^cublas(Lt)?64_13\.dll$/i.test(n) : (n: string) => /^libcublas(Lt)?\.so\./.test(n);
      for (const e of await fs.readdir(path.join(apart, "all"), { recursive: true, withFileTypes: true }))
        if ((e.isFile() || e.isSymbolicLink()) && (mine(e.name) || /^LICENSE/i.test(e.name))) await fs.rename(path.join(e.parentPath, e.name), path.join(made, e.name));
      if (!await present(path.join(made, x.folder === "uv" ? exe("uv") : CUBLAS.file))) throw new UserError(t`${x.name} does not contain ${x.title}.`, 422);
      await fs.rm(dir, { recursive: true, force: true });
      await fs.rename(made, dir);
    } finally { await fs.rm(apart, { recursive: true, force: true }).catch(() => {}); }
  }

  /** The folder above a program that says which Python packages it needs. */
  private async project(program: string): Promise<string | null> {
    for (const d of [path.dirname(program), path.dirname(path.dirname(program))]) if (await present(path.join(d, "uv.lock"))) return d;
    return null;
  }

  /** The engine's own Python environment, with the exact versions its makers chose. uv brings Python too where there is none. */
  private async python(top: string, program: string, signal: AbortSignal): Promise<void> {
    const dir = await this.project(program), uv = await this.uv();
    if (!dir || !path.resolve(dir).startsWith(path.resolve(top))) return;
    if (!uv) throw new UserError(t`uv was not found.`, 424);
    this.set({ phase: "python" });
    let said = "";
    const code = await new Promise<number | string | null>((resolve) => {
      const p = spawn(uv, ["sync", "--frozen", "--no-progress"], { cwd: dir, env: { ...process.env, VIRTUAL_ENV: "", UV_PROJECT_ENVIRONMENT: ".venv" }, stdio: ["ignore", "pipe", "pipe"], windowsHide: true, signal, killSignal: "SIGKILL" });
      for (const s of [p.stdout, p.stderr]) s.on("data", (d) => { said = (said + d).slice(-4000); });
      p.once("error", (e) => resolve(e.message)); p.once("close", resolve);
    });
    signal.throwIfAborted();
    for (const l of said.split("\n")) if (l.trim()) this.q.engine.log(`[uv] ${l}`);
    if (code !== 0) throw new UserError(t`The Python environment could not be made: ${said.trim().split("\n").at(-1)?.slice(0, 300) || String(code)}`, 422);
  }

  /** Why a copy that Quarry installed cannot work, as those made before it knew what else they need. */
  async incomplete(b: Backend, program: string): Promise<boolean> {
    if (!b.needs?.uv || !this.installed(b.id)) return false;
    const dir = await this.project(program);
    return dir !== null && !await present(path.join(dir, ".venv"));
  }

  /** A new folder every time: the one in use is never written to. */
  private async folder(id: string, tag: string): Promise<string> {
    const dir = path.join(this.root, id, `${tag.replace(/[^\w.-]+/g, "_").slice(0, 60)}-${Date.now().toString(36)}`);
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, MARK), "");
    return dir;
  }

  private async program(top: string, name: string): Promise<string | null> {
    const same = (s: string) => (isWindows ? s.toLowerCase() : s), want = same(exe(name)), found = (await fs.readdir(top, { recursive: true, withFileTypes: true })).filter((e) => e.isFile() && same(e.name) === want).map((e) => path.join(e.parentPath, e.name)).sort((a, b) => a.length - b.length);
    for (const f of found) { if (!isWindows) await fs.chmod(f, 0o755); if (await isExecutable(f)) return f; }
    return null;
  }

  /** Try it before switching to it: a package can need libraries or a system that this computer does not have. */
  private async starts(program: string, signal: AbortSignal): Promise<void> {
    this.set({ phase: "check" });
    const why = await new Promise<string | null>((resolve) => {
      let said = "", slow = false;
      const p = spawn(program, ["--version"], { cwd: path.dirname(program), stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
      // On Windows what it started would outlive it, and keep its folder in use.
      const end = () => { if (isWindows && p.pid) void run("taskkill", ["/PID", String(p.pid), "/T", "/F"]); else p.kill("SIGKILL"); }, late = setTimeout(() => { slow = true; end(); }, this.patienceMs);
      if (signal.aborted) end(); else signal.addEventListener("abort", end, { once: true });
      for (const s of [p.stdout, p.stderr]) s.on("data", (d) => { if (said.length < 4000) said += d; });
      p.once("error", (e) => { clearTimeout(late); resolve(e.message); });
      p.once("close", (code, by) => {
        clearTimeout(late); signal.removeEventListener("abort", end);
        // Any answer will do, even "unknown option": what matters is that the system could start it.
        const missing = /error while loading shared libraries:.*|.*version `[\w.]+' not found.*|Library not loaded:.*/.exec(said)?.[0];
        resolve(slow ? t`it did not answer in time` : missing ?? (code === 127 || code === 126 || (code !== null && code >>> 0 >= 0xc0000000) || by ? said.trim().split("\n").at(-1) || String(by ?? code) : null));
      });
    });
    signal.throwIfAborted();
    if (why) throw new UserError(t`This package does not start on this computer: ${why.slice(0, 300)}. Nothing has changed: try another one.`, 422);
  }

  /** What building needs, and what it will be built for. */
  private async tools(b: Backend): Promise<{ missing: string[]; flags: string[]; label: string; kind: Accel; path: string }> {
    const has = async (...names: string[]) => { for (const n of names) if (await which(n)) return true; return false; };
    const missing = (await Promise.all(([["git", ["git"]], ["cmake", ["cmake"]], [isWindows ? "Visual Studio Build Tools" : t`a C++ compiler`, isWindows ? ["cl", "clang-cl"] : ["c++", "g++", "clang++"]]] as [string, string[]][]).map(async ([n, l]) => (await has(...l) ? "" : n)))).filter(Boolean);
    // Visual Studio is found by cmake itself, and is not on PATH.
    if (isWindows && await run(path.join(process.env["ProgramFiles(x86)"] ?? "", "Microsoft Visual Studio", "Installer", "vswhere.exe"), ["-property", "installationPath"])) missing.splice(missing.indexOf("Visual Studio Build Tools"), missing.includes("Visual Studio Build Tools") ? 1 : 0);
    const cuda = ["/opt/cuda/bin", "/usr/local/cuda/bin"].find((d) => existsSync(path.join(d, "nvcc"))), hw = await this.hardware();
    const kind: Accel = hw.nvidia !== null && (cuda || await has("nvcc")) && b.build!.cuda ? "cuda" : process.platform === "darwin" ? "metal" : await has("glslc") && b.build!.vulkan ? "vulkan" : "cpu";
    return { missing, kind, label: { cuda: "CUDA", vulkan: "Vulkan", metal: "Metal" }[kind as string] ?? "CPU", flags: kind === "cuda" ? b.build!.cuda! : kind === "vulkan" ? b.build!.vulkan! : [], path: [process.env.PATH ?? "", ...(cuda ? [cuda] : [])].join(path.delimiter) };
  }

  private async build(b: Backend & { repo: string }, commit: string, signal: AbortSignal): Promise<Installed> {
    const tools = await this.tools(b), log = (l: string) => this.q.engine.log(`[${b.id}] ${l}`);
    this.set({ tag: commit.slice(0, 7), phase: "source" });
    await this.space(8 * 2 ** 30);
    const src = path.join(this.root, "sources", b.id);
    await fs.rm(src, { recursive: true, force: true });
    const step = (cmd: string, args: string[]) => new Promise<void>((resolve, reject) => {
      log(`$ ${[cmd, ...args].join(" ")}`);
      const p = spawn(cmd, args, { cwd: this.root, env: { ...process.env, PATH: tools.path, GIT_TERMINAL_PROMPT: "0" }, stdio: ["ignore", "pipe", "pipe"], windowsHide: true, detached: !isWindows });
      if (p.pid) try { os.setPriority(p.pid, os.constants.priority.PRIORITY_LOW); } catch { /* it only makes the computer busier */ }
      const stop = () => { if (isWindows) void run("taskkill", ["/PID", String(p.pid), "/T", "/F"]); else try { process.kill(-p.pid!, "SIGTERM"); } catch { /* gone */ } };
      signal.addEventListener("abort", stop, { once: true });
      for (const s of [p.stdout, p.stderr]) { let rest = ""; s.setEncoding("utf8"); s.on("data", (d: string) => { const l = (rest + d).split(/\r\n|\n|\r/); rest = l.pop()!.slice(-4000); for (const x of l) { if (!x) continue; log(x); const at = /^\[\s*(\d+)(?:%\]|\/(\d+)\])/.exec(x); if (at && this.job?.phase === "build") this.set({ doneBytes: Number(at[1]), totalBytes: Number(at[2] ?? 100) }); } }); }
      p.once("error", (e) => reject(e));
      p.once("close", (code) => { signal.removeEventListener("abort", stop); if (signal.aborted) reject(signal.reason); else if (code) reject(new UserError(t`The build failed. The log in Activity says why.`, 422)); else resolve(); });
    });
    try {
      await step("git", ["init", "-q", src]);
      await step("git", ["-C", src, "fetch", "--depth", "1", `${this.github.site}/${b.repo}`, commit]);
      await step("git", ["-C", src, "checkout", "-q", "--detach", "FETCH_HEAD"]);
      // Addresses inside the project are relative to where it lives.
      await step("git", ["-C", src, "remote", "add", "origin", `${this.github.site}/${b.repo}`]);
      await step("git", ["-C", src, "submodule", "update", "--init", "--recursive", "--depth", "1"]);
      const got = await run("git", ["-C", src, "rev-parse", "HEAD"]), at = await run("git", ["-C", src, "log", "-1", "--format=%cI"]);
      if (got !== commit) throw new UserError(t`The build failed. The log in Activity says why.`, 422);
      this.set({ phase: "build", doneBytes: 0, totalBytes: 0 });
      const out = path.join(src, "build-quarry");
      // One file with everything in it: the sources can go once it is ready.
      await step("cmake", ["-S", src, "-B", out, "-DCMAKE_BUILD_TYPE=Release", "-DBUILD_SHARED_LIBS=OFF", ...tools.flags]);
      await step("cmake", ["--build", out, "--config", "Release", "--target", b.build!.target, "--parallel", String(Math.max(1, os.availableParallelism() - 2))]);
      const made = await this.program(out, b.program!);
      if (!made) throw new UserError(t`The build failed. The log in Activity says why.`, 422);
      const dir = await this.folder(b.id, commit.slice(0, 7)), program = path.join(dir, path.basename(made));
      await fs.copyFile(made, program);
      if (!isWindows) await fs.chmod(program, 0o755);
      await this.starts(program, signal);
      return { repo: b.repo, tag: commit.slice(0, 7), at: at ? new Date(at).toISOString() : new Date().toISOString(), variant: tools.label, kind: tools.kind, dir, commit };
    } finally { await fs.rm(src, { recursive: true, force: true }).catch(() => {}); }
  }

  /** An engine by its address. A copy of a known one works like it; a new one brings a quarry.json that says how to drive it. */
  add(link: unknown, like?: unknown): Promise<string> { return this.alone(() => this.adding(link, like)); }
  private async adding(link: unknown, like?: unknown): Promise<string> {
    const asked = repoOf(link), info = await this.github.repo(asked), repo = info.name, known = builtin.filter((b) => b.program);
    const same = known.find((b) => b.repo?.toLowerCase() === repo.toLowerCase()) ?? this.q.backends.find((b) => b.repo?.toLowerCase() === repo.toLowerCase());
    if (same) return same.id;
    if (like !== undefined && like !== "" && !known.some((b) => b.id === like)) throw new UserError(t`Unknown engine.`);
    const [owner, name] = repo.split("/") as [string, string], slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9.-]+/g, "-").replace(/^[^a-z0-9]+|[-.]+$/g, "").slice(0, 40) || "engine";
    const file = like ? null : await this.github.file(repo, "quarry.json");
    let m: Record<string, unknown>;
    if (file !== null) {
      try { m = JSON.parse(file); } catch { throw new UserError(t`The quarry.json of ${repo} cannot be read.`, 422); }
      if (!m || typeof m !== "object" || Array.isArray(m)) throw new UserError(t`The quarry.json of ${repo} cannot be read.`, 422);
    } else {
      const base = like || known.find((b) => b.repo?.toLowerCase() === info.source?.toLowerCase())?.id || known.find((b) => slug(name).replace(/[-.]/g, "").includes(b.id.replace(/[-.]/g, "")))?.id;
      if (!base) throw new UserError(t`Quarry does not know this engine. Say which one it works like.`, 409);
      m = { like: base };
    }
    const home = path.join(this.q.home, "backends"), files = (await fs.readdir(home).catch(() => [] as string[])).filter((f) => f.endsWith(".json")).map((f) => f.slice(0, -5).toLowerCase());
    // Nor the name of a file of the user's, or of an engine that is gone and left its folder in the settings.
    const taken = new Set([...TAKEN, ...files, ...Object.keys(this.q.store.config.backends), ...this.q.backends.map((b) => b.id)]);
    let id = slug(typeof m.id === "string" ? m.id : name);
    if (taken.has(id)) id = slug(`${owner}-${name}`);
    for (let n = 2; taken.has(id); n++) id = `${slug(`${owner}-${name}`).slice(0, 36)}-${n}`;
    const same_name = this.q.backends.some((b) => b.name.toLowerCase() === String(m.name ?? name).toLowerCase());
    const made = { ...m, id, repo, name: same_name ? `${String(m.name ?? name)} (${owner})` : String(m.name ?? name), ...(typeof m.description === "string" ? {} : { description: info.description.slice(0, 200) }) };
    fromManifest(made, "quarry.json"); // says what is wrong with it
    await fs.mkdir(home, { recursive: true });
    await fs.writeFile(path.join(home, `${id}.json`), JSON.stringify(made, null, 2) + "\n", { flag: "wx" });
    await this.q.refresh();
    return id;
  }

  /** Take away what Quarry installed; an engine that was added goes from the list too. The user's own folders are never touched. */
  async remove(id: string): Promise<void> {
    const b = this.q.backend(id);
    if (!b) throw new UserError(t`Unknown engine.`, 404);
    if (this.job) throw new UserError(t`Another engine is being installed.`, 409);
    const e = this.q.engine;
    if (e.changing || (e.state.backend === id && e.state.status !== "idle" && e.state.status !== "error")) throw new UserError(t`Unload the model first.`, 409);
    if (!this.installed(id) && !b.added) throw new UserError(t`Quarry did not install ${b.name}.`, 409);
    this.removing++; // no installation starts meanwhile
    try {
      await this.alone(async () => {
        await this.q.store.update((c) => { delete c.backends[id]; });
        delete this.updates[id];
        if (b.file) await fs.rm(b.file, { force: true });
      });
      await this.sweep();
      await this.q.refresh();
    } finally { this.removing--; }
  }

  /** Folders left by earlier versions. What a running model uses, or one being loaded may, stays until next time. */
  private sweep(): Promise<void> {
    return this.alone(async () => {
      if (this.q.store.warning) return; // the settings were lost: what is installed is not known
      const apart = new Set(["downloads", "sources", "tools"]), parts = path.join(this.root, "downloads");
      for (const f of await fs.readdir(parts).catch(() => [] as string[])) { const s = await fs.lstat(path.join(parts, f)).catch(() => null); if (s?.isFile() && f.endsWith(".part") && Date.now() - s.mtimeMs > 7 * DAY) await fs.rm(path.join(parts, f), { force: true }); }
      const folders = async (dir: string) => (await fs.readdir(dir, { withFileTypes: true }).catch(() => [])).filter((e) => e.isDirectory()).map((e) => path.join(dir, e.name)); // links are not followed
      for (const id of await folders(this.root)) {
        if (apart.has(path.basename(id))) continue;
        for (const dir of await folders(id)) {
          const { engine, store } = this.q;
          if (engine.changing) return;
          const kept = [...Object.values(store.config.backends).flatMap((b) => [b.installed?.dir, b.path]), engine.program].filter((d): d is string => Boolean(d));
          if (await present(path.join(dir, MARK)) && !kept.some((k) => path.resolve(k) === path.resolve(dir) || inside(k, dir))) await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {});
        }
        await fs.rmdir(id).catch(() => {}); // only when empty
      }
    });
  }
}
