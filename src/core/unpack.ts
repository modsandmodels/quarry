import { spawn } from "node:child_process";
import { createReadStream, createWriteStream, promises as fs } from "node:fs";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import zlib from "node:zlib";
import { t } from "./i18n.ts";
import { UserError } from "./types.ts";
import { isWindows } from "./util.ts";

/** What must stay free on the disk while unpacking: a small package can hold any amount. */
const SPARE = 512 * 2 ** 20;

const broken = () => new UserError(t`The package is damaged or of an unknown kind.`, 502);

/** Unpack into an empty folder. Nothing in a package can end up, or point, outside it. */
export async function unpack(file: string, name: string, dir: string, signal: AbortSignal): Promise<void> {
  await fs.mkdir(dir, { recursive: true });
  const full = new AbortController(), either = AbortSignal.any([signal, full.signal]);
  const guard = setInterval(() => { void fs.statfs(dir).then((s) => { if (s.bavail * s.bsize < SPARE) full.abort(); }, () => {}); }, 250);
  try { if (/\.zip$/i.test(name)) await unzip(file, dir, either); else await untar(file, dir, either); }
  catch (e) { if (full.signal.aborted && !signal.aborted) throw new UserError(t`The disk is full. Free some space and resume.`, 507); throw e; }
  finally { clearInterval(guard); }
  await contained(dir);
}

async function untar(file: string, dir: string, signal: AbortSignal): Promise<void> {
  // Windows 10 and later have tar too. Both refuse absolute names and "..".
  const tar = isWindows ? path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe") : "tar";
  const code = await new Promise<number | null>((resolve) => {
    const p = spawn(tar, ["-xf", file, "-C", dir, ...(isWindows ? [] : ["--no-same-owner"])], { stdio: "ignore", windowsHide: true, signal });
    p.once("error", () => resolve(null)); p.once("exit", resolve);
  });
  signal.throwIfAborted();
  if (code !== 0) throw broken();
}

/** Refuses a folder with a link that leads outside it. */
export async function contained(dir: string): Promise<void> {
  const root = await fs.realpath(dir);
  for (const e of await fs.readdir(root, { recursive: true, withFileTypes: true })) {
    if (!e.isSymbolicLink()) continue;
    const link = path.join(e.parentPath, e.name), to = path.resolve(e.parentPath, await fs.readlink(link)), real = await fs.realpath(link).catch(() => to);
    if (![to, real].every((p) => p === root || p.startsWith(root + path.sep))) throw broken();
  }
}

/** Zip files as release tools write them. Linux often has no program for these. */
async function unzip(file: string, dir: string, signal: AbortSignal): Promise<void> {
  const fh = await fs.open(file, "r");
  try {
    const { size } = await fh.stat(), tail = Buffer.alloc(Math.min(size, 65_557));
    await fh.read(tail, 0, tail.length, size - tail.length);
    const end = tail.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]));
    if (end < 0 || end + 22 > tail.length) throw broken();
    const count = tail.readUInt16LE(end + 10), length = tail.readUInt32LE(end + 12), start = tail.readUInt32LE(end + 16);
    if (start + length > size || length > 64 * 2 ** 20 || count === 0xffff || start === 0xffffffff) throw broken(); // zip64: nobody publishes engines over 4 GB
    // Links are made last: with none in place, no file can be written through one.
    const list = Buffer.alloc(length), links: [to: string, at: string][] = [];
    await fh.read(list, 0, length, start);
    for (let i = 0, at = 0; i < count; i++) {
      signal.throwIfAborted();
      if (at + 46 > length || list.readUInt32LE(at) !== 0x02014b50) throw broken();
      const method = list.readUInt16LE(at + 10), crc = list.readUInt32LE(at + 16), packed = list.readUInt32LE(at + 20), full = list.readUInt32LE(at + 24), nameLength = list.readUInt16LE(at + 28);
      const mode = list.readUInt16LE(at + 40), local = list.readUInt32LE(at + 42), name = list.toString("utf8", at + 46, at + 46 + nameLength).replaceAll("\\", "/");
      at += 46 + nameLength + list.readUInt16LE(at + 30) + list.readUInt16LE(at + 32);
      const parts = name.split("/").filter(Boolean);
      if (!parts.length || name.startsWith("/") || parts.some((p) => p === ".." || p === "." || /[:\0]/.test(p))) throw broken();
      const target = path.join(dir, ...parts);
      if (name.endsWith("/")) { await fs.mkdir(target, { recursive: true }); continue; }
      const head = Buffer.alloc(30);
      await fh.read(head, 0, 30, local);
      if (head.readUInt32LE(0) !== 0x04034b50 || (method !== 0 && method !== 8)) throw broken();
      const from = local + 30 + head.readUInt16LE(26) + head.readUInt16LE(28);
      if (from + packed > size) throw broken();
      await fs.mkdir(path.dirname(target), { recursive: true });
      let sum = 0, n = 0;
      const checked = async function* (src: AsyncIterable<Buffer>) { for await (const c of src) { sum = zlib.crc32(c, sum); if ((n += c.length) > full) throw broken(); yield c; } };
      if ((mode & 0o170000) === 0o120000) { // a link: its text is where it points
        if (packed > 4096) throw broken();
        const text = Buffer.alloc(packed);
        await fh.read(text, 0, packed, from);
        links.push([(method ? zlib.inflateRawSync(text, { maxOutputLength: 4096 }) : text).toString("utf8"), target]);
        continue;
      }
      if (!packed) { await fs.writeFile(target, "", { flag: "wx" }); continue; }
      const body = createReadStream(file, { start: from, end: from + packed - 1 }), out = createWriteStream(target, { flags: "wx", mode: mode & 0o111 ? 0o755 : 0o644 });
      await (method ? pipeline(body, zlib.createInflateRaw(), checked, out, { signal }) : pipeline(body, checked, out, { signal })).catch((e) => { signal.throwIfAborted(); throw (e as NodeJS.ErrnoException).code === "ENOSPC" || e instanceof UserError ? e : broken(); });
      if (n !== full || sum !== crc) throw broken();
    }
    for (const [to, at] of links) await fs.symlink(to, at).catch(() => { throw broken(); });
  } finally { await fh.close(); }
}
