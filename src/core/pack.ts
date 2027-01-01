import { promises as fs } from "node:fs";
import path from "node:path";

/** What a .basalt file is made of, from its first 64 KiB. Folders of sections (tokenizer/…, mtp/…) count by the whole name. */
export function sections(head: Buffer): string[] {
  const out: string[] = [];
  if (head.length < 64 || head.toString("latin1", 0, 8) !== "BASALTMF") return out;
  for (let i = 0, at = 64; i < head.readUInt32LE(12) && at + 128 <= head.length; i++, at += 128) out.push(head.toString("latin1", at, at + 64).split("\0")[0]!);
  return out;
}

const WORD = /[\w./-]/;
/** One answer for each name and version of the program. */
const known = new Map<string, { stamp: string; names: Map<string, boolean> }>();

/** Which of these names stand on their own somewhere in a file. Read in pieces: a program can be hundreds of MB. */
async function inFile(file: string, names: Set<string>): Promise<Set<string>> {
  const found = new Set<string>(), f = await fs.open(file, "r").catch(() => null);
  if (!f) return found;
  try {
    const keep = 300, b = Buffer.allocUnsafe((4 << 20) + keep);
    for (let held = 0, pos = 0; found.size < names.size;) {
      const { bytesRead } = await f.read(b, held, 4 << 20, pos), end = held + bytesRead;
      if (!bytesRead) break;
      pos += bytesRead;
      const piece = b.subarray(0, end);
      for (const n of names) for (let at = found.has(n) ? -1 : piece.indexOf(n); at >= 0; at = piece.indexOf(n, at + 1)) {
        const before = at ? String.fromCharCode(piece[at - 1]!) : "", after = at + n.length < end ? String.fromCharCode(piece[at + n.length]!) : "";
        if (!WORD.test(before) && !WORD.test(after)) { found.add(n); break; }
      }
      held = Math.min(keep, end);
      b.copyWithin(0, end - held, end);
    }
  } finally { await f.close(); }
  return found;
}

/**
 * The parts of a pack that an engine has never heard of. Basalt names every part it reads, so a name that appears neither
 * in the program nor in its server came after it. It works for copies and changed versions too: they know what they know.
 */
export async function unknownParts(program: string, parts: string[]): Promise<string[]> {
  const names = [...new Set(parts)].filter((n) => /^[a-z][\w.]{2,62}$/.test(n)), s = await fs.stat(program).catch(() => null);
  if (!s || !names.length) return [];
  const stamp = `${s.size}-${s.mtimeMs}`;
  let k = known.get(program);
  if (k?.stamp !== stamp) known.set(program, k = { stamp, names: new Map() });
  const ask = new Set(names.filter((n) => !k.names.has(n)));
  if (ask.size) {
    const found = await inFile(program, ask), top = path.dirname(path.dirname(program));
    for (const dir of ["serve", "tools"]) {
      if (found.size === ask.size) break;
      for (const e of await fs.readdir(path.join(top, dir), { recursive: true, withFileTypes: true }).catch(() => [])) {
        const left = new Set([...ask].filter((n) => !found.has(n)));
        if (!left.size) break;
        if (e.isFile() && e.name.endsWith(".py")) for (const n of await inFile(path.join(e.parentPath, e.name), left)) found.add(n);
      }
    }
    for (const n of ask) k.names.set(n, found.has(n));
  }
  return names.filter((n) => !k.names.get(n));
}
