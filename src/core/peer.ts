import { promises as fs } from "node:fs";
import type { Socket } from "node:net";
import os from "node:os";
import { isWindows, run } from "./util.ts";

/**
 * 127.0.0.1 is shared by every user of the computer, and this API starts programs. Linux says who owns the other end of
 * a connection: only this user and root may talk to Quarry. Windows says which program does; it must run in this user's
 * desktop session, or belong to this user. Who cannot be told is refused. On a Mac there is no such list.
 */
export function uidOf(table: string, clientPort: number, serverPort: number, client = "127.0.0.1"): number | null {
  const hex = (n: number) => n.toString(16).toUpperCase().padStart(4, "0"), ip = (a: string) => a.split(".").reverse().map((n) => Number(n).toString(16).toUpperCase().padStart(2, "0")).join("");
  // Some programs use IPv6 sockets for IPv4 addresses too: they are in a table of their own.
  const ends = (a: string, port: number) => [ip(a), `0000000000000000FFFF0000${ip(a)}`].map((x) => `${x}:${hex(port)}`), from = ends(client, clientPort), to = ends("127.0.0.1", serverPort);
  for (const line of table.split("\n")) {
    const c = line.trim().split(/\s+/);
    if (from.includes(c[1]!) && to.includes(c[2]!)) return Number(c[7]);
  }
  return null;
}

/** The program at the client's end, from `netstat -ano -p TCP`. Its words are translated, its columns are not. */
export function pidOf(table: string, clientPort: number, serverPort: number, client = "127.0.0.1"): number | null {
  for (const line of table.split(/\r?\n/)) {
    const c = line.trim().split(/\s+/);
    if (c[1] === `${client}:${clientPort}` && c[2] === `127.0.0.1:${serverPort}`) return Number(c.at(-1)) || null;
  }
  return null;
}
/** The session of a program, from `tasklist /fo csv /nh`: "name","pid","session name","session number","memory". */
export function sessionOf(csv: string, pid: number): number | null {
  const m = [...csv.matchAll(/^"[^"]*","(\d+)","[^"]*","(\d+)"/gm)].find((x) => Number(x[1]) === pid);
  return m ? Number(m[2]) : null;
}

const tasks = async (pid: number, ...more: string[]) => sessionOf(await run("tasklist", ["/fi", `pid eq ${pid}`, ...more, "/fo", "csv", "/nh"], 8000) ?? "", pid);
let own: Promise<number | null> | null = null;
const known = new Map<number, { at: number; ok: Promise<boolean> }>();
/** Asked once for each program: Windows takes a while to answer. */
function trusted(pid: number): Promise<boolean> {
  const old = known.get(pid);
  if (old && Date.now() - old.at < 30_000) return old.ok;
  const ok = (async () => {
    own ??= tasks(process.pid);
    const [mine, its] = await Promise.all([own, tasks(pid)]);
    if (mine === null) own = null; // no answer: ask again next time
    // Session 0 belongs to the system's services, of any user.
    if (its !== null && its === mine && its !== 0) return true;
    const name = [process.env.USERDOMAIN, os.userInfo().username].filter(Boolean).join("\\");
    return await tasks(pid, "/fi", `username eq ${name}`) !== null;
  })();
  if (known.size > 500) known.clear();
  known.set(pid, { at: Date.now(), ok });
  void ok.then((yes) => { if (!yes) known.delete(pid); }, () => known.delete(pid));
  return ok;
}

const seen = new WeakMap<Socket, Promise<boolean>>();
export function isOwnUser(s: Socket): Promise<boolean> {
  let ok = seen.get(s);
  if (!ok) seen.set(s, ok = check(s).catch(() => false));
  return ok;
}
async function check({ remotePort, localPort, remoteAddress = "" }: Socket): Promise<boolean> {
  if (!remotePort || !localPort) return false;
  const client = remoteAddress.replace(/^::ffff:/i, "");
  if (isWindows) {
    const pid = pidOf(await run("netstat", ["-ano", "-p", "TCP"], 8000) ?? "", remotePort, localPort, client);
    return pid !== null && (pid === process.pid || trusted(pid));
  }
  if (process.platform !== "linux" || !process.getuid) return true;
  for (const f of ["/proc/net/tcp", "/proc/net/tcp6"]) {
    const uid = uidOf(await fs.readFile(f, "utf8").catch(() => ""), remotePort, localPort, client);
    if (uid !== null) return uid === process.getuid() || uid === 0;
  }
  return false;
}
