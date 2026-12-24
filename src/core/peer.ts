import { promises as fs } from "node:fs";
import type { Socket } from "node:net";

/**
 * 127.0.0.1 is shared by every user of the computer, and this API starts programs. On Linux the kernel says who
 * owns the other end of a connection; only this user and root may talk to Quarry. Elsewhere there is no such list.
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

const seen = new WeakMap<Socket, Promise<boolean>>();
export function isOwnUser(s: Socket): Promise<boolean> {
  let ok = seen.get(s);
  if (!ok) seen.set(s, ok = check(s));
  return ok;
}
async function check({ remotePort, localPort }: Socket): Promise<boolean> {
  if (process.platform !== "linux" || !process.getuid) return true;
  const table = await fs.readFile("/proc/net/tcp", "utf8").catch(() => null);
  if (table === null) return true; // not readable in this sandbox: nothing to tell users apart with
  const uid = remotePort && localPort ? uidOf(table, remotePort, localPort) : null;
  return uid === process.getuid() || uid === 0;
}
