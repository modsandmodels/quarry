import { promises as fs } from "node:fs";
import path from "node:path";

export interface FileInfo {
  sizeBytes: number;
  architecture?: string;
  contextLength?: number;
  moe?: boolean;
  problem?: string;
}

const SCALAR: Record<number, number> = { 0: 1, 1: 1, 2: 2, 3: 2, 4: 4, 5: 4, 6: 4, 7: 1, 10: 8, 11: 8, 12: 8 };

class NeedMore extends Error {}

class Reader {
  pos = 0;
  readonly b: Buffer;
  constructor(b: Buffer) { this.b = b; }
  skip(n: number) { if (this.pos + n > this.b.length) throw new NeedMore(); this.pos += n; return this.pos - n; }
  u32() { return this.b.readUInt32LE(this.skip(4)); }
  u64() { return Number(this.b.readBigUInt64LE(this.skip(8))); }
  str() { const n = this.u64(); const at = this.skip(n); return this.b.toString("utf8", at, at + n); }
  value(type: number): unknown {
    if (type === 8) return this.str();
    if (type === 9) {
      const t = this.u32(), n = this.u64();
      if (SCALAR[t]) this.skip(SCALAR[t] * n);
      else for (let i = 0; i < n; i++) this.value(t);
      return undefined;
    }
    const size = SCALAR[type];
    if (!size) throw new Error("tipo GGUF sconosciuto");
    const at = this.skip(size);
    if (type === 4) return this.b.readUInt32LE(at);
    if (type === 5) return this.b.readInt32LE(at);
    if (type === 10) return Number(this.b.readBigUInt64LE(at));
    return undefined;
  }
}

function parseGguf(b: Buffer) {
  const r = new Reader(b);
  r.skip(4);
  const version = r.u32();
  if (version < 2) throw new Error(`versione GGUF ${version} non supportata`);
  const tensors = r.u64(), count = r.u64();
  const meta = new Map<string, unknown>();
  for (let i = 0; i < count; i++) { const k = r.str(); meta.set(k, r.value(r.u32())); }
  let last = 0;
  for (let i = 0; i < tensors; i++) {
    r.str();
    r.skip(8 * r.u32());
    r.u32();
    last = Math.max(last, r.u64());
  }
  return { meta, dataEnd: r.pos + last };
}

async function head(file: string, bytes: number, from = 0): Promise<Buffer> {
  const f = await fs.open(file, "r");
  try {
    const b = Buffer.alloc(bytes);
    const { bytesRead } = await f.read(b, 0, bytes, from);
    return b.subarray(0, bytesRead);
  } finally { await f.close(); }
}

/** Metadata of the GGUF that starts at `from`; null when the file ends before they do. */
async function readGguf(file: string, from: number) {
  for (let n = 1 << 20; ; n *= 4) {
    const b = await head(file, n, from);
    try {
      const { meta, dataEnd } = parseGguf(b);
      const text = (k: string) => { const v = meta.get(k); return typeof v === "string" ? v : undefined; };
      const count = (k: string) => { const v = meta.get(k); return typeof v === "number" ? v : undefined; };
      const architecture = text("general.architecture");
      return { dataEnd, info: { architecture, contextLength: count(`${architecture}.context_length`), moe: (count(`${architecture}.expert_count`) ?? 0) > 0 } };
    } catch (e) {
      if (!(e instanceof NeedMore)) throw e;
      if (b.length < n || n >= 1 << 28) return null;
    }
  }
}

const packs = new Map<string, Pick<FileInfo, "contextLength" | "moe">>();

/** A .basalt pack keeps its GGUF metadata as JSON in the "meta" section (64-byte header, then 128-byte section entries). */
async function basaltInfo(file: string, stamp: string): Promise<Pick<FileInfo, "contextLength" | "moe">> {
  const key = `${file}|${stamp}`, known = packs.get(key);
  if (known) return known;
  const b = await head(file, 65536), info: Pick<FileInfo, "contextLength" | "moe"> = {};
  for (let i = 0, at = 64; i < b.readUInt32LE(12) && at + 128 <= b.length; i++, at += 128) {
    if (b.toString("latin1", at, at + 5) !== "meta\0") continue;
    const bytes = Number(b.readBigUInt64LE(at + 72));
    if (bytes > 1 << 27) break;
    const kv: Record<string, unknown> = JSON.parse((await head(file, bytes, Number(b.readBigUInt64LE(at + 64)))).toString("utf8")).gguf_kv ?? {};
    const find = (end: string) => Object.entries(kv).find(([k, v]) => k.endsWith(end) && typeof v === "number")?.[1] as number | undefined;
    info.contextLength = find(".context_length");
    const experts = find(".expert_count");
    if (experts !== undefined) info.moe = experts > 0;
  }
  packs.set(key, info);
  return info;
}

const SHARD = /-(\d{5})-of-(\d{5})\.gguf$/i;

export async function inspect(file: string): Promise<FileInfo> {
  let size: number, stamp: string;
  try {
    const s = await fs.stat(file);
    if (!s.isFile()) return { sizeBytes: 0, problem: "Il percorso non è un file." };
    size = s.size;
    stamp = `${s.size}-${s.mtimeMs}`;
  } catch { return { sizeBytes: 0, problem: "File non trovato." }; }

  const ext = path.extname(file).toLowerCase();
  try {
    if (ext === ".basalt") {
      const b = await head(file, 64);
      if (b.toString("latin1", 0, 8) !== "BASALTMF") return { sizeBytes: size, problem: "File corrotto: intestazione Basalt non valida." };
      const expected = b.length >= 24 && b.readUInt32LE(8) === 2 ? Number(b.readBigUInt64LE(16)) : 0;
      if (expected > size) return { sizeBytes: size, problem: "File incompleto: la copia o il download si è interrotto." };
      // Extra facts only: the engine itself decides whether the pack is good.
      return { sizeBytes: size, ...(b.length === 64 ? await basaltInfo(file, stamp).catch(() => ({})) : {}) };
    }
    if (ext === ".gguf") {
      if ((await head(file, 4)).toString("latin1") !== "GGUF") return { sizeBytes: size, problem: "File corrotto: intestazione GGUF non valida." };
      const parsed = await readGguf(file, 0);
      if (!parsed) return { sizeBytes: size, problem: "File incompleto: metadati troncati." };
      const info: FileInfo = { sizeBytes: size, ...parsed.info };
      if (parsed.dataEnd > size) info.problem = "File incompleto: la copia o il download si è interrotto.";
      const shard = SHARD.exec(file);
      if (shard) {
        for (let i = 2; i <= Number(shard[2]); i++) {
          const part = file.replace(SHARD, `-${String(i).padStart(5, "0")}-of-${shard[2]}.gguf`);
          const s = await fs.stat(part).catch(() => null);
          if (!s) { info.problem = `Manca una parte del modello: ${path.basename(part)}`; break; }
          info.sizeBytes += s.size;
        }
      }
      return info;
    }
    return { sizeBytes: size };
  } catch (e) {
    return { sizeBytes: size, problem: `File non leggibile: ${(e as Error).message}` };
  }
}

/** Model files under a folder: first shards only, no projectors, no hidden folders. */
export async function findModelFiles(dir: string, depth = 4): Promise<string[]> {
  const out: string[] = [];
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const e of entries) {
    if (e.name.startsWith(".")) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (depth > 0) out.push(...await findModelFiles(p, depth - 1)); continue; }
    const shard = SHARD.exec(e.name);
    if (/mmproj/i.test(e.name) || (shard && Number(shard[1]) !== 1)) continue;
    if (/\.(gguf|basalt)$/i.test(e.name) && !/-(0[2-9]|[1-9]\d)\.basalt$/i.test(e.name)) out.push(p);
    else if (/^strata-.+\.json$/i.test(e.name)) out.push(p);
  }
  return out.sort();
}

export async function findProjector(modelPath: string): Promise<string | undefined> {
  const dir = path.dirname(modelPath);
  const names = await fs.readdir(dir).catch(() => [] as string[]);
  const found = names.filter((n) => /mmproj.*\.gguf$/i.test(n)).sort()[0];
  return found && path.join(dir, found);
}
