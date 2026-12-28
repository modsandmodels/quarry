import { promises as fs } from "node:fs";
import type { Socket } from "node:net";
import { isWindows, run } from "./util.ts";

/**
 * 127.0.0.1 is shared by every user of the computer, and this API starts programs. On Linux the kernel says who
 * owns the other end of a connection; only this user and root may talk to Quarry. Windows says which program does, and
 * each signed-in user has a session of their own: that is asked only while somebody else is signed in too. On a Mac
 * there is no such list.
 */
export function uidOf(table: string, clientPort: number, serverPort: number): number | null {
  const hex = (n: number) => n.toString(16).toUpperCase().padStart(4, "0");
  const from = `0100007F:${hex(clientPort)}`, to = `0100007F:${hex(serverPort)}`;
  for (const line of table.split("\n")) {
    const c = line.trim().split(/\s+/);
    if (c[1] === from && c[2] === to) return Number(c[7]);
  }
  return null;
}

/** The program at the client's end, from `netstat -ano -p TCP`. Its words are translated, its columns are not. */
export function pidOf(table: string, clientPort: number, serverPort: number): number | null {
  for (const line of table.split(/\r?\n/)) {
    const c = line.trim().split(/\s+/);
    if (c[1] === `127.0.0.1:${clientPort}` && c[2] === `127.0.0.1:${serverPort}`) return Number(c.at(-1)) || null;
  }
  return null;
}
/** Session numbers from `tasklist /fo csv /nh`: "name","pid","session name","session number","memory". */
export const sessionsOf = (csv: string): number[] => [...csv.matchAll(/^"[^"]*","\d+","[^"]*","(\d+)"/gm)].map((m) => Number(m[1]));

let others: { at: number; own: Promise<number | null> } | null = null;
/** Our session when somebody else is signed in as well, else null: the desktop runs once for each. */
function shared(): Promise<number | null> {
  if (!others || Date.now() - others.at > 20_000) others = { at: Date.now(), own: (async () => {
    const [desks, me] = await Promise.all([run("tasklist", ["/fi", "imagename eq explorer.exe", "/fo", "csv", "/nh"], 8000), run("tasklist", ["/fi", `pid eq ${process.pid}`, "/fo", "csv", "/nh"], 8000)]);
    const own = sessionsOf(me ?? "")[0];
    return own !== undefined && sessionsOf(desks ?? "").some((s) => s !== own) ? own : null;
  })() };
  return others.own;
}

const seen = new WeakMap<Socket, Promise<boolean>>();
export function isOwnUser(s: Socket): Promise<boolean> {
  let ok = seen.get(s);
  if (!ok) seen.set(s, ok = check(s));
  return ok;
}
async function check({ remotePort, localPort }: Socket): Promise<boolean> {
  if (isWindows) {
    const own = await shared();
    if (own === null) return true;
    const pid = remotePort && localPort ? pidOf(await run("netstat", ["-ano", "-p", "TCP"], 8000) ?? "", remotePort, localPort) : null;
    return pid === process.pid || (pid !== null && sessionsOf(await run("tasklist", ["/fi", `pid eq ${pid}`, "/fo", "csv", "/nh"], 8000) ?? "")[0] === own);
  }
  if (process.platform !== "linux" || !process.getuid) return true;
  const table = await fs.readFile("/proc/net/tcp", "utf8").catch(() => null);
  if (table === null) return true; // not readable in this sandbox: nothing to tell users apart with
  const uid = remotePort && localPort ? uidOf(table, remotePort, localPort) : null;
  return uid === process.getuid() || uid === 0;
}
