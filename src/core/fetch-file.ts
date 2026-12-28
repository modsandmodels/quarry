import { createHash, type Hash } from "node:crypto";
import { createReadStream, promises as fs } from "node:fs";
import http from "node:http";
import https from "node:https";
import path from "node:path";
import { UserError } from "./types.ts";
import { sleep } from "./util.ts";
import { t } from "./i18n.ts";

/**
 * A GET for large files. Node's own fetch speaks HTTP/2 with a 64 KB window, which holds a fast line down to a few MB/s;
 * this one lets the system size the window. Private headers stay with the first host when a reply leads to another.
 */
export async function getFile(url: string, headers: Record<string, string>, signal: AbortSignal): Promise<http.IncomingMessage> {
  let at = new URL(url), send = headers;
  for (let hops = 0; hops < 6; hops++) {
    const r = await new Promise<http.IncomingMessage>((resolve, reject) => {
      const q = (at.protocol === "https:" ? https : http).get(at, { headers: send, signal, agent: false }, resolve);
      q.once("error", reject);
    });
    const to = [301, 302, 303, 307, 308].includes(r.statusCode!) ? r.headers.location : undefined;
    if (!to) return r;
    r.destroy();
    const next = new URL(to, at);
    if (next.protocol !== at.protocol && next.protocol !== "https:") throw new Error(t`Unsafe redirect.`);
    if (next.origin !== at.origin) { const { authorization: _, ...open } = send; send = open; }
    at = next;
  }
  throw new Error(t`Too many redirects.`);
}

export const sizeOf = (f: string) => fs.stat(f).then((s) => (s.isFile() ? s.size : -1), () => 0);
export const present = (f: string) => fs.lstat(f).then(() => true, () => false);

export async function digest(file: string, h: Hash, signal: AbortSignal, at: (n: number) => void): Promise<number> {
  let n = 0;
  for await (const c of createReadStream(file, { highWaterMark: 1 << 20, signal })) { h.update(c); at(n += c.length); }
  return n;
}

export interface Wanted {
  url: string; headers: Record<string, string>;
  /** Who sends it, for the messages. */
  site: string; refused: (status: number) => UserError;
  /** Where it grows. The caller gives it its real name once this returns. */
  part: string; size: number;
  /** null when the site publishes none: then only the size is checked. */
  sha256: string | null;
  name: string; signal: AbortSignal; at: (n: number) => void; checking?: (on: boolean) => void; stallMs?: number; retryMs?: number;
}

/** Download a file, going on from what is already there, through cuts and stalls, and check it. */
export async function fetchVerified({ url, headers, site, refused, part, size, sha256, name, signal, at, checking, stallMs = 60_000, retryMs = 2000 }: Wanted): Promise<void> {
  await fs.mkdir(path.dirname(part), { recursive: true });
  if (await sizeOf(part) > size) await fs.rm(part);
  let hash = createHash("sha256"), pos = 0;
  if (await present(part)) { checking?.(true); pos = await digest(part, hash, signal, at); checking?.(false); }
  const fh = await fs.open(part, await present(part) ? "r+" : "w+");
  try {
    for (let failures = 0; pos < size;) {
      signal.throwIfAborted();
      const stall = new AbortController(), started = pos;
      let timer = setTimeout(() => stall.abort(), stallMs);
      try {
        const r = await getFile(url, { ...headers, range: `bytes=${pos}-`, "accept-encoding": "identity" }, AbortSignal.any([signal, stall.signal])), status = r.statusCode!;
        if (status !== 206 && status !== 200) {
          r.destroy();
          const e = refused(status);
          if (status !== 429 && status < 500) throw e;
          throw new Error(e.message);
        }
        const from = status === 206 ? Number(/^bytes (\d+)-/.exec(r.headers["content-range"] ?? "")?.[1]) : 0;
        if (from !== pos) { if (from !== 0) { r.destroy(); throw new Error(t`${site} sent a different part of the file.`); } hash = createHash("sha256"); pos = 0; }
        for await (const c of r as AsyncIterable<Buffer>) {
          clearTimeout(timer);
          timer = setTimeout(() => stall.abort(), stallMs);
          if (pos + c.length > size) throw new UserError(t`${site} sent more data than expected.`, 502);
          for (let w = 0; w < c.length;) w += (await fh.write(c, w, c.length - w, pos + w)).bytesWritten;
          hash.update(c);
          at(pos += c.length);
        }
        if (pos < size) throw new Error(t`The connection was cut.`);
      } catch (e) {
        signal.throwIfAborted();
        if (e instanceof UserError || (e as NodeJS.ErrnoException).code === "ENOSPC") throw e;
        if (pos > started) failures = 0;
        if (++failures > 6) throw new UserError(t`The connection to ${site} keeps dropping. Resume when it is back: it goes on from here.`, 502);
        await Promise.race([sleep(Math.min(60_000, retryMs * 2 ** (failures - 1))), new Promise((r) => signal.addEventListener("abort", r, { once: true }))]);
      } finally { clearTimeout(timer); }
    }
    await fh.truncate(size);
    await fh.sync();
  } finally { await fh.close(); }
  if (sha256 && hash.digest("hex") !== sha256) { await fs.rm(part, { force: true }); throw new UserError(t`${name} arrived damaged and was thrown away. Resume to download it again.`, 502); }
}
