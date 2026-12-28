import { promises as fs } from "node:fs";
import os from "node:os";
import { isWindows, run } from "./util.ts";

/** `usedMiB` is null where the system says how much memory a card has, but not how much is in use. */
export interface Gpu { name: string; usedMiB: number | null; totalMiB: number; utilization: number | null; temperature: number | null }
export interface SystemInfo {
  ram: { usedMiB: number; totalMiB: number; availableMiB: number };
  /** Dedicated GPUs whose driver reports memory; empty when none can be read. */
  gpus: Gpu[];
  /** Memory held by the engine's own processes. */
  engine: { ramMiB: number | null; vramMiB: number | null } | null;
}

const MiB = 1 << 20;
const field = (s: string | undefined) => { const n = Number.parseFloat(s ?? ""); return Number.isFinite(n) ? n : null; };

export async function readRam(): Promise<SystemInfo["ram"]> {
  const totalMiB = os.totalmem() / MiB;
  let availableMiB = os.freemem() / MiB;
  if (process.platform === "linux") {
    const m = /^MemAvailable:\s+(\d+)/m.exec(await fs.readFile("/proc/meminfo", "utf8").catch(() => ""));
    if (m) availableMiB = Number(m[1]) / 1024;
  }
  return { totalMiB, availableMiB, usedMiB: totalMiB - availableMiB };
}

let noNvidia = 0;
async function nvidia(args: string[]): Promise<string[][]> {
  if (Date.now() < noNvidia) return [];
  const out = await run("nvidia-smi", [...args, "--format=csv,noheader,nounits"], 2500);
  if (out === null) { noNvidia = Date.now() + 30_000; return []; }
  return out.split("\n").filter(Boolean).map((l) => l.split(",").map((s) => s.trim()));
}

async function amdgpu(): Promise<Gpu[]> {
  if (process.platform !== "linux") return [];
  const out: Gpu[] = [];
  for (const card of await fs.readdir("/sys/class/drm").catch(() => [] as string[])) {
    if (!/^card\d+$/.test(card)) continue;
    const read = async (f: string) => field(await fs.readFile(`/sys/class/drm/${card}/device/${f}`, "utf8").catch(() => ""));
    const total = await read("mem_info_vram_total"), used = await read("mem_info_vram_used");
    // Integrated GPUs only expose a small carve-out of system RAM.
    if (total && used !== null && total >= 4096 * MiB)
      out.push({ name: `AMD ${card}`, usedMiB: used / MiB, totalMiB: total / MiB, utilization: await read("gpu_busy_percent"), temperature: null });
  }
  return out;
}

/** What the card may still take. With no figure for what is in use, all of it: better a load that fails than one refused for nothing. */
export const freeMiB = (g: Gpu): number => Math.max(0, g.totalMiB - (g.usedMiB ?? 0));

/** Intel's own cards say how much memory they have, and nothing about its use. Those inside a processor have none of their own. */
async function intel(): Promise<Gpu[]> {
  if (process.platform !== "linux") return [];
  const out: Gpu[] = [], base = "/sys/class/drm";
  for (const card of await fs.readdir(base).catch(() => [] as string[])) {
    if (!/^card\d+$/.test(card) || (await fs.readFile(`${base}/${card}/device/vendor`, "utf8").catch(() => "")).trim() !== "0x8086") continue;
    for (const f of ["device/tile0/physical_vram_size_bytes", "lmem_total_bytes"]) {
      const total = Number((await fs.readFile(`${base}/${card}/${f}`, "utf8").catch(() => "")).trim());
      if (total >= 1024 * MiB) { out.push({ name: `Intel ${card}`, usedMiB: null, totalMiB: total / MiB, utilization: null, temperature: null }); break; }
    }
  }
  return out;
}

const WINDOWS_CARDS = `Get-ItemProperty 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}\\0*' -ErrorAction SilentlyContinue | Where-Object { $_.'HardwareInformation.qwMemorySize' } | ForEach-Object { "card|$($_.'HardwareInformation.qwMemorySize')|$($_.DriverDesc)" }; Get-CimInstance Win32_PerfFormattedData_GPUPerformanceCounters_GPUAdapterMemory -ErrorAction SilentlyContinue | ForEach-Object { "use|$($_.DedicatedUsage)" }`;
/** The answer to WINDOWS_CARDS. Its counters do not say which card they are about, so use is only known on a computer with one card. */
export function windowsCards(text: string): Gpu[] {
  const rows = text.split(/\r?\n/).map((l) => l.trim().split("|")), used = rows.filter((r) => r[0] === "use").map((r) => Number(r[1])).filter((n) => n > 0);
  const all = rows.filter((r) => r[0] === "card"), cards = all.filter((r) => Number(r[1]) >= 3072 * MiB && !/nvidia/i.test(r[2] ?? "")); // NVIDIA's own tool tells more about those
  return cards.map((r) => ({ name: r[2]!, totalMiB: Number(r[1]) / MiB, usedMiB: all.length === 1 && used.length === 1 ? used[0]! / MiB : null, utilization: null, temperature: null }));
}
/** An engine came or went: what was read before says nothing about now. */
export const forgetCards = (): void => { windowsRead = null; };
let windowsRead: { at: number; cards: Promise<Gpu[]> } | null = null;
/** Starting PowerShell takes a second: one answer serves for a while. */
function windows(): Promise<Gpu[]> {
  if (!isWindows) return Promise.resolve([]);
  if (!windowsRead || Date.now() - windowsRead.at > 15_000) windowsRead = { at: Date.now(), cards: run("powershell", ["-NoProfile", "-NonInteractive", "-Command", WINDOWS_CARDS], 10_000).then((t) => windowsCards(t ?? "")) };
  return windowsRead.cards;
}

export async function readGpus(): Promise<Gpu[]> {
  const rows = await nvidia(["--query-gpu=name,memory.used,memory.total,utilization.gpu,temperature.gpu"]);
  const gpus = rows.flatMap((r): Gpu[] => {
    const used = field(r[1]), total = field(r[2]);
    return used === null || !total ? [] : [{ name: r[0] ?? "GPU", usedMiB: used, totalMiB: total, utilization: field(r[3]), temperature: field(r[4]) }];
  });
  return [...gpus, ...(await Promise.all([amdgpu(), intel(), windows()])).flat()];
}

/** The process and all its descendants. */
export async function processTree(root: number): Promise<number[]> {
  const children = new Map<number, number[]>();
  const add = (pid: number, ppid: number) => children.set(ppid, [...(children.get(ppid) ?? []), pid]);
  if (process.platform === "linux") {
    await Promise.all((await fs.readdir("/proc")).filter((n) => /^\d+$/.test(n)).map(async (n) => {
      const s = await fs.readFile(`/proc/${n}/stat`, "utf8").catch(() => "");
      const ppid = s.slice(s.lastIndexOf(")") + 2).split(" ")[1];
      if (ppid) add(Number(n), Number(ppid));
    }));
  } else if (isWindows) {
    const out = await run("powershell", ["-NoProfile", "-Command", "Get-CimInstance Win32_Process | % { \"$($_.ProcessId) $($_.ParentProcessId)\" }"], 8000);
    for (const l of (out ?? "").split(/\r?\n/)) { const [a, b] = l.split(" ").map(Number); if (a && b) add(a, b); }
  } else {
    for (const l of (await run("ps", ["-axo", "pid=,ppid="]) ?? "").split("\n")) { const [a, b] = l.trim().split(/\s+/).map(Number); if (a && b) add(a, b); }
  }
  const out = [root];
  for (let i = 0; i < out.length; i++) out.push(...(children.get(out[i]!) ?? []));
  return out;
}

async function engineMemory(root: number): Promise<SystemInfo["engine"]> {
  // Walking processes on Windows costs a PowerShell start; the totals are enough there.
  const pids = isWindows ? [root] : await processTree(root);
  let ram: number | null = null;
  if (process.platform === "linux") {
    ram = 0;
    for (const p of pids) {
      const m = /^VmRSS:\s+(\d+)/m.exec(await fs.readFile(`/proc/${p}/status`, "utf8").catch(() => ""));
      ram += m ? Number(m[1]) / 1024 : 0;
    }
  }
  const apps = await nvidia(["--query-compute-apps=pid,used_memory"]);
  const mine = apps.filter((r) => pids.includes(Number(r[0]))).map((r) => field(r[1])).filter((v) => v !== null);
  return { ramMiB: ram, vramMiB: mine.length ? mine.reduce((a, b) => a + b, 0) : null };
}

export async function readSystem(enginePid?: number): Promise<SystemInfo> {
  const [ram, gpus, engine] = await Promise.all([readRam(), readGpus(), enginePid ? engineMemory(enginePid) : null]);
  return { ram, gpus, engine };
}
