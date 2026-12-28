import { execFile } from "node:child_process";
import { constants, promises as fs } from "node:fs";
import { createServer } from "node:net";
import os from "node:os";
import path from "node:path";
import { t } from "./i18n.ts";

export const isWindows = process.platform === "win32";
export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export function run(cmd: string, args: string[], timeout = 4000): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout, windowsHide: true, maxBuffer: 4 << 20 }, (err, out, stderr) =>
      resolve(err ? null : (out || stderr).trim()));
  });
}

export async function isFile(p: string): Promise<boolean> {
  return fs.stat(p).then((s) => s.isFile(), () => false);
}

export async function isExecutable(p: string): Promise<boolean> {
  return (await isFile(p)) && fs.access(p, isWindows ? constants.F_OK : constants.X_OK).then(() => true, () => false);
}

export async function which(name: string): Promise<string | undefined> {
  const names = [isWindows ? `${name}.exe` : name]; // a .cmd cannot be started without a shell
  for (const dir of (process.env.PATH ?? "").split(path.delimiter).filter(Boolean))
    for (const n of names) if (await isExecutable(path.join(dir, n))) return path.join(dir, n);
  return undefined;
}

/** Like Promise.all over a list, with at most `limit` running: open files are a limited resource. */
export async function eachLimited<T, R>(items: T[], limit: number, f: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => { while (next < items.length) { const i = next++; out[i] = await f(items[i]!); } }));
  return out;
}

/** Write beside the target, then rename: a crash never leaves half a file. */
export async function writeAtomic(file: string, text: string | Uint8Array): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const target = await fs.realpath(file).catch(() => file);
  const mode = await fs.stat(target).then((s) => s.mode & 0o777, () => 0o600);
  const tmp = `${target}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  try {
    await fs.writeFile(tmp, text, { mode });
    await fs.rename(tmp, target);
  } catch (e) {
    await fs.rm(tmp, { force: true });
    throw e;
  }
}

export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const a = s.address();
      s.close(() => (a && typeof a === "object" ? resolve(a.port) : reject(new Error("no port"))));
    });
  });
}

export async function getJson(url: string, timeout = 1500): Promise<any> {
  const r = await fetch(url, { signal: AbortSignal.timeout(timeout) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}

export const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

export function configHome(): string {
  if (process.env.QUARRY_HOME) return process.env.QUARRY_HOME;
  if (isWindows) return path.join(process.env.APPDATA ?? path.join(os.homedir(), "AppData", "Roaming"), "Quarry");
  if (process.platform === "darwin") return path.join(os.homedir(), "Library", "Application Support", "Quarry");
  return path.join(process.env.XDG_CONFIG_HOME ?? path.join(os.homedir(), ".config"), "quarry");
}

/** Split a command line the way a shell does, without running one. */
export function splitArgs(text: string): string[] {
  const out: string[] = [];
  let cur = "", quote = "", started = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quote) {
      if (c === quote) quote = "";
      else if (c === "\\" && quote === '"' && /["\\]/.test(text[i + 1] ?? "")) cur += text[++i];
      else cur += c;
    } else if (c === '"' || c === "'") { quote = c; started = true; }
    else if (/\s/.test(c)) { if (started) out.push(cur); cur = ""; started = false; }
    else { cur += c; started = true; }
  }
  if (quote) throw new Error(t`Unclosed quotes in the extra arguments.`);
  if (started) out.push(cur);
  return out;
}
