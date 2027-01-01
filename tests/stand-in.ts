import { execFileSync } from "node:child_process";
import { mkdtempSync, promises as fs, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { exe } from "../src/core/backends/shared.ts";

const windows = process.platform === "win32";
let launcher: Buffer | null = null;
/** Windows only starts real programs: a tiny one, made by the compiler that comes with it, runs the script beside it. */
function program(): Buffer {
  if (launcher) return launcher;
  const dir = mkdtempSync(path.join(os.tmpdir(), "quarry-stand-in-")), src = path.join(dir, "a.cs"), out = path.join(dir, "a.exe");
  writeFileSync(src, `using System; using System.Diagnostics; using System.Reflection;
class A { static int Main() {
  string me = Assembly.GetExecutingAssembly().Location, line = Environment.CommandLine; int i = line.StartsWith("\\"") ? line.IndexOf('"', 1) + 1 : line.IndexOf(' ');
  var p = Process.Start(new ProcessStartInfo(@"${process.execPath}", "\\"" + me + ".cjs\\" " + (i < 0 ? "" : line.Substring(i))) { UseShellExecute = false });
  p.WaitForExit(); return p.ExitCode; } }`);
  execFileSync(path.join(process.env.SystemRoot ?? "C:\\Windows", "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe"), ["/nologo", `/out:${out}`, src], { stdio: "pipe" });
  launcher = readFileSync(out);
  rmSync(dir, { recursive: true, force: true });
  return launcher;
}

/** The files of a program called `name` that does what this JavaScript says, on any system. */
export const standIn = (name: string, js: string): { name: string; data: Buffer }[] =>
  windows ? [{ name: exe(name), data: program() }, { name: `${exe(name)}.cjs`, data: Buffer.from(js) }] : [{ name, data: Buffer.from(`#!${process.execPath}\n${js}\n`) }];

export async function putStandIn(dir: string, name: string, js: string): Promise<void> {
  await fs.mkdir(dir, { recursive: true });
  for (const f of standIn(name, js)) await fs.writeFile(path.join(dir, f.name), f.data, { mode: 0o755 });
}
/** One of the servers in this folder, under the name of the real one. */
export const fake = (file: string): string => `import(${JSON.stringify(new URL(file, import.meta.url).href)});`;
