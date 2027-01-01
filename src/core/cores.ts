import { promises as fs } from "node:fs";
import { isWindows, run } from "./util.ts";

/** Processors that mix fast cores with small ones. Logical processors by kind, and how many physical cores they are. */
export interface Cores { performance: number[]; efficiency: number[]; performanceCores: number; efficiencyCores: number }
/** Which of them the engines use: "auto" leaves it to each engine. */
export type CoreChoice = "auto" | "performance" | "all";
export const CORE_CHOICES: readonly CoreChoice[] = ["auto", "performance", "all"];
export interface CoreUse { choice: Exclude<CoreChoice, "auto">; cores: Cores }

/** "0-3,8" as Linux writes it. */
export const cpuList = (text: string): number[] => text.trim().split(",").filter(Boolean).flatMap((p) => { const [a, b] = p.split("-").map(Number); return Array.from({ length: (b ?? a!) - a! + 1 }, (_, i) => a! + i); });

interface Cpu { id: number; /** Logical processors of one core share it. */ core: string; fast: boolean }
const sorted = (cpus: Cpu[]): Cores | null => {
  const of = (fast: boolean) => cpus.filter((c) => c.fast === fast), ids = (l: Cpu[]) => l.map((c) => c.id).sort((a, b) => a - b), count = (l: Cpu[]) => new Set(l.map((c) => c.core)).size;
  const p = of(true), e = of(false);
  return p.length && e.length ? { performance: ids(p), efficiency: ids(e), performanceCores: count(p), efficiencyCores: count(e) } : null;
};

/** Intel's hybrid processors say it outright; on ARM the kernel rates every core, and the small ones are far below the best. */
export async function linuxCores(sys = "/sys/devices"): Promise<Cores | null> {
  const read = (f: string) => fs.readFile(`${sys}/${f}`, "utf8").catch(() => null), online = cpuList(await read("system/cpu/online") ?? "");
  const core = async (id: number) => await read(`system/cpu/cpu${id}/topology/thread_siblings_list`) ?? String(id);
  const fast = await read("cpu_core/cpus"), small = [await read("cpu_atom/cpus"), await read("cpu_lowpower/cpus")].filter((x) => x !== null);
  if (fast !== null && small.length) {
    const quick = new Set(cpuList(fast)), all = [...quick, ...new Set(small.flatMap(cpuList))].filter((id) => !online.length || online.includes(id));
    return sorted(await Promise.all(all.map(async (id) => ({ id, core: await core(id), fast: quick.has(id) }))));
  }
  const rated = (await Promise.all(online.map(async (id) => ({ id, power: Number(await read(`system/cpu/cpu${id}/cpu_capacity`) ?? NaN) })))).filter((c) => c.power > 0), best = Math.max(0, ...rated.map((c) => c.power));
  // Cores of one kind differ by a few points among themselves.
  return rated.length === online.length ? sorted(await Promise.all(rated.map(async (c) => ({ id: c.id, core: await core(c.id), fast: c.power >= best * 0.7 })))) : null;
}

/** GetSystemCpuSetInformation: one record for each logical processor, with its core and its efficiency class (higher is faster). */
const WINDOWS = `$ErrorActionPreference='Stop'
Add-Type -Namespace Q -Name Cpu -MemberDefinition '[DllImport("kernel32.dll")] public static extern bool GetSystemCpuSetInformation(IntPtr b, uint n, out uint r, IntPtr p, uint f);'
$n=[uint32]0; [void][Q.Cpu]::GetSystemCpuSetInformation([IntPtr]::Zero,0,[ref]$n,[IntPtr]::Zero,0)
$m=[Runtime.InteropServices.Marshal]; $b=$m::AllocHGlobal([int]$n)
if([Q.Cpu]::GetSystemCpuSetInformation($b,$n,[ref]$n,[IntPtr]::Zero,0)){ for($i=0;$i -lt $n;$i+=$m::ReadInt32($b,$i)){ "$($m::ReadInt16($b,$i+12)) $($m::ReadByte($b,$i+14)) $($m::ReadByte($b,$i+15)) $($m::ReadByte($b,$i+18))" } }`;

/** Lines of "group processor core class". */
export function windowsCores(text: string): Cores | null {
  const rows = text.split(/\r?\n/).map((l) => l.trim().split(/\s+/).map(Number)).filter((r) => r.length === 4 && r.every(Number.isInteger)) as [number, number, number, number][], best = Math.max(0, ...rows.map((r) => r[3]));
  return sorted(rows.map(([group, id, core, kind]) => ({ id: group * 64 + id, core: `${group}.${core}`, fast: kind === best })));
}
export const readWindowsCores = (): Promise<string | null> => run("powershell", ["-NoProfile", "-NonInteractive", "-Command", WINDOWS], 15_000);

/** Level 0 is the fastest, and comes last in the system's numbering. */
export function macCores(text: string): Cores | null {
  const [p, e, lp, le] = text.trim().split(/\s+/).map(Number);
  return p && e && lp && le ? { performance: Array.from({ length: lp }, (_, i) => le + i), efficiency: Array.from({ length: le }, (_, i) => i), performanceCores: p, efficiencyCores: e } : null;
}

/** null where all cores are alike, or the system does not say. */
export async function readCores(): Promise<Cores | null> {
  if (process.platform === "linux") return linuxCores();
  if (isWindows) return windowsCores(await readWindowsCores() ?? "");
  return process.platform === "darwin" ? macCores(await run("sysctl", ["-n", "hw.perflevel0.physicalcpu", "hw.perflevel1.physicalcpu", "hw.perflevel0.logicalcpu", "hw.perflevel1.logicalcpu"]) ?? "") : null;
}

/** One thread for each physical core in use: two on one core get in each other's way. */
export const threadsFor = ({ choice, cores }: CoreUse): number => cores.performanceCores + (choice === "all" ? cores.efficiencyCores : 0);
/** The logical processors in use, as the hexadecimal mask llama.cpp takes. */
export const maskFor = ({ choice, cores }: CoreUse): string => `0x${[...cores.performance, ...(choice === "all" ? cores.efficiency : [])].reduce((m, i) => m | (1n << BigInt(i)), 0n).toString(16)}`;
