/**
 * An update for real: two packaged versions, the older one running, and a stand-in for GitHub that offers the newer.
 * `build` changes package.json and dist, so use a checkout to throw away; on Windows `run` installs Quarry on the computer.
 */
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { sleep } from "../src/core/util.ts";

const windows = process.platform === "win32", root = path.join(import.meta.dirname, ".."), OLD = "9.0.0", NEW = "9.0.1", GITHUB = "http://127.0.0.1:7496", port = 7495;
const name = (v: string) => `Quarry-${v}-${windows ? "win-x64.exe" : "linux-x86_64.AppImage"}`, file = (v: string) => path.join(root, "release", name(v));

if (process.argv[2] === "build") {
  const node = (...args: string[]) => execFileSync(process.execPath, args, { cwd: root, stdio: "inherit" });
  const pkg = path.join(root, "package.json"), text = await fs.readFile(pkg, "utf8");
  for (const v of [OLD, NEW]) {
    await fs.writeFile(pkg, text.replace(/"version": "[^"]+"/, `"version": "${v}"`));
    node("scripts/build.mjs");
    const main = path.join(root, "dist", "app", "main.cjs"), code = await fs.readFile(main, "utf8");
    if (!code.includes("https://api.github.com")) throw new Error("the address of GitHub is not where it was");
    await fs.writeFile(main, code.replace("https://api.github.com", GITHUB));
    node("node_modules/electron-builder/cli.js", ...(windows ? ["--win", "nsis"] : ["--linux", "AppImage"]), "--x64", "--publish", "never");
  }
  await fs.writeFile(pkg, text);
  process.exit(0);
}

const body = await fs.readFile(file(NEW));
http.createServer((req, res) => {
  const from = Number(/bytes=(\d+)-/.exec(req.headers.range ?? "")?.[1] ?? 0);
  if (req.url === "/file") { res.writeHead(206, { "content-range": `bytes ${from}-${body.length - 1}/${body.length}` }); return void res.end(body.subarray(from)); }
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify(req.url!.includes("quarry/releases") ? [{ tag_name: `v${NEW}`, published_at: "2027-02-01T00:00:00Z", body: "", html_url: "", assets: [{ name: name(NEW), state: "uploaded", size: body.length, digest: `sha256:${createHash("sha256").update(body).digest("hex")}`, browser_download_url: `${GITHUB}/file` }] }] : []));
}).listen(Number(new URL(GITHUB).port), "127.0.0.1");

const call = async (p: string, b?: object): Promise<any> => { const r = await fetch(`http://127.0.0.1:${port}${p}`, b && { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) }), j = await r.json(); if (!r.ok) throw new Error(`${p}: ${JSON.stringify(j)}`); return j; };
const state = () => call("/api/state").catch(() => null);
async function wait(what: string, f: (s: any) => unknown, seconds = 120): Promise<any> {
  for (const end = Date.now() + seconds * 1000; ;) { const s = await state(); if (s && f(s)) { console.log(what); return s; } if (Date.now() > end) throw new Error(`${what}: not in time. ${JSON.stringify(s && { version: s.version, news: s.news, update: s.update })}`); await sleep(300); }
}

// On Windows the new version is opened by the installer, with the user's own folders: the settings must be there.
const temp = await fs.mkdtemp(path.join(os.tmpdir(), "quarry-update-")), home = windows ? path.join(process.env.APPDATA!, "Quarry") : path.join(temp, "home");
await fs.mkdir(home, { recursive: true });
await fs.writeFile(path.join(home, "config.json"), JSON.stringify({ agentGuide: false, updates: false, language: "en", port, modelDirs: [] }));
let program = path.join(temp, "Quarry.AppImage");
if (windows) {
  execFileSync(file(OLD), ["/S"]);
  const programs = path.join(process.env.LOCALAPPDATA!, "Programs");
  for (const d of await fs.readdir(programs)) if (await fs.access(path.join(programs, d, "Quarry.exe")).then(() => true, () => false)) program = path.join(programs, d, "Quarry.exe");
} else { await fs.copyFile(file(OLD), program); await fs.chmod(program, 0o755); }
console.log(program);
spawn(program, ["--hidden"], { detached: true, stdio: "ignore", env: { ...process.env, ...(windows ? {} : { QUARRY_HOME: home }) } }).unref();

await wait("the old version is running", (s) => s.version === OLD);
await call("/api/update/check", {});
await wait("it knows of the new one, and can take it", (s) => s.news?.version === NEW && s.news.possible && !s.update);
await call("/api/update", {});
await wait("downloaded, checked and waiting for a restart", (s) => { if (s.update?.status === "error") throw new Error(s.update.error); return s.update?.status === "ready"; });
if ((await state()).version !== OLD) throw new Error("it restarted by itself");
await call("/api/update/restart", {});
await wait("the new version is running", (s) => s.version === NEW);
await call("/api/update/check", {});
await wait("with nothing more to update", (s) => s.news === null && s.update === null);
for (let n = 0; ; n++) {
  const left = await fs.readdir(path.join(home, "update")).catch(() => []);
  if (!left.length) break;
  if (n > 25) throw new Error(`left over: ${left}`);
  await sleep(1000);
}
console.log("and no files left over");
if (windows) execFileSync("taskkill", ["/IM", "Quarry.exe", "/F"]);
else for (const pid of await fs.readdir("/proc")) if (/^\d+$/.test(pid) && (await fs.readFile(`/proc/${pid}/environ`, "utf8").catch(() => "")).includes(`QUARRY_HOME=${home}`)) process.kill(Number(pid), "SIGTERM");
process.exit(0);
