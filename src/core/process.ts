import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, promises as fs } from "node:fs";
import path from "node:path";
import { type Launch, UserError } from "./types.ts";
import { isWindows, run, sleep, writeAtomic } from "./util.ts";
import { t } from "./i18n.ts";

const CUDA_DIRS = ["/opt/cuda/bin", "/usr/local/cuda/bin"];

function pathWithCuda(): string {
  const cur = process.env.PATH ?? "";
  const extra = isWindows ? [] : CUDA_DIRS.filter((d) => existsSync(d) && !cur.split(":").includes(d));
  return [cur, ...extra].join(path.delimiter);
}

const alive = (pid: number, signal: NodeJS.Signals | 0 = 0) => { try { process.kill(pid, signal); return true; } catch { return false; } };

async function killTree(pid: number, graceMs: number, gone: () => boolean): Promise<boolean> {
  if (isWindows) {
    // Windows has no SIGTERM for console programs without a shared console: end the tree.
    await run("taskkill", ["/PID", String(pid), "/T", "/F"], 10_000);
  } else {
    alive(-pid, "SIGTERM");
    for (const end = Date.now() + graceMs; !gone() && Date.now() < end;) await sleep(50);
    // The leader can exit before its children: check the whole group.
    for (const end = Date.now() + 2000; alive(-pid) && Date.now() < end;) await sleep(50);
    if (alive(-pid)) alive(-pid, "SIGKILL");
  }
  const done = () => gone() && (isWindows || !alive(-pid));
  for (const end = Date.now() + 5000; !done() && Date.now() < end;) await sleep(50);
  return done();
}

const readRecord = (file: string) => fs.readFile(file, "utf8").then(JSON.parse).catch(() => null);

/** One engine process and everything it starts. */
export class EngineProcess {
  readonly child: ChildProcess;
  readonly exited: Promise<void>;
  exitText: string | null = null;
  private readonly pidFile: string;
  private recorded: Promise<void> = Promise.resolve();

  constructor(launch: Launch, port: number, pidFile: string, onLog: (line: string) => void) {
    this.pidFile = pidFile;
    this.child = spawn(launch.command, launch.args, {
      cwd: launch.cwd, env: { ...process.env, PATH: pathWithCuda(), ...launch.env },
      stdio: ["ignore", "pipe", "pipe"], detached: !isWindows, windowsHide: true,
    });
    for (const s of [this.child.stdout!, this.child.stderr!]) {
      let rest = "";
      s.setEncoding("utf8");
      s.on("data", (d: string) => {
        const lines = (rest + d).split(/\r\n|\n|\r/);
        rest = lines.pop()!.slice(-4000);
        for (const l of lines) if (l) onLog(l);
      });
      s.on("end", () => { if (rest) onLog(rest); });
    }
    this.exited = new Promise((resolve) => {
      const done = (text: string) => { this.exitText ??= text; resolve(); };
      this.child.once("error", (e) => done(t`it did not start: ${e.message}`));
      this.child.once("exit", (code, sig) => done(sig ? t`ended by signal ${sig}` : t`ended with code ${code}`));
    });
    if (this.pid) this.recorded = writeAtomic(pidFile, JSON.stringify({ pid: this.pid, port, command: launch.command, ...(launch.config ? { config: launch.args.at(-1) } : {}) })).catch(() => {});
  }

  get pid(): number | undefined { return this.child.pid; }

  async stop(graceMs = 15_000): Promise<void> {
    if (!this.pid) return;
    // The record stays if the engine does: the next start tries again.
    if (!(await killTree(this.pid, graceMs, () => this.exitText !== null))) throw new UserError(t`The engine (process ${this.pid}) will not stop: its memory is still in use. Try again.`, 500);
    await this.recorded;
    if ((await readRecord(this.pidFile))?.pid === this.pid) await fs.rm(this.pidFile, { force: true });
  }
}

/** End an engine left behind when Quarry itself was killed. Only a process that still matches our record is touched. */
export async function reapOrphan(pidFile: string): Promise<boolean> {
  const rec = await readRecord(pidFile), forget = () => fs.rm(pidFile, { force: true });
  if (!Number.isInteger(rec?.pid) || rec.pid <= 1 || !alive(rec.pid)) { await forget(); return false; }
  const cmd = process.platform === "linux"
    ? (await fs.readFile(`/proc/${rec.pid}/cmdline`, "utf8").catch(() => "")).replaceAll("\0", " ")
    : isWindows
      ? await run("powershell", ["-NoProfile", "-Command", `(Get-CimInstance Win32_Process -Filter 'ProcessId=${rec.pid}').CommandLine`], 8000) ?? ""
      : await run("ps", ["-p", String(rec.pid), "-o", "command="]) ?? "";
  // The port is random per launch, so pid and port together identify our engine. One that reads it from a file is known by that file.
  const ours = typeof rec.config === "string" && rec.config ? cmd.includes(rec.config) : Number.isInteger(rec.port) && new RegExp(`(^|\\D)${rec.port}(\\D|$)`).test(cmd);
  if (!ours) { await forget(); return false; }
  const ended = await killTree(rec.pid, 5000, () => !alive(rec.pid));
  if (ended) await forget();
  return ended;
}
