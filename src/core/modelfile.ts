import { promises as fs } from "node:fs";
import path from "node:path";
import { FamilyReader, sizeProblem } from "./sizes.ts";
import { sections } from "./pack.ts";
import { t } from "./i18n.ts";

export interface FileInfo {
  sizeBytes: number;
  architecture?: string;
  contextLength?: number;
  moe?: boolean;
  /** Which image model it is, recognised by its weights; see sizes.ts. */
  family?: string;
  /** Which audio.cpp model it is. Its files are GGUF too, but only that engine reads them. */
  audio?: string;
  /** As the file declares it. */
  license?: string;
  /** The picture size a .safetensors declares, as "1024x1024". */
  resolution?: string;
  problem?: string;
  /** What a .basalt is made of. */
  parts?: string[];
}

/** Block length and bytes per block of each ggml type, to know where the last tensor ends. */
const BLOCK: Record<number, [number, number]> = {
  0: [1, 4], 1: [1, 2], 2: [32, 18], 3: [32, 20], 6: [32, 22], 7: [32, 24], 8: [32, 34], 9: [32, 36], 10: [256, 84], 11: [256, 110], 12: [256, 144], 13: [256, 176],
  14: [256, 210], 15: [256, 292], 16: [256, 66], 17: [256, 74], 18: [256, 104], 19: [256, 50], 20: [32, 18], 21: [256, 110], 22: [256, 82], 23: [256, 88], 24: [1, 1],
  25: [1, 2], 26: [1, 4], 27: [1, 8], 28: [1, 8], 29: [256, 56], 30: [1, 2], 34: [256, 54], 35: [256, 64],
};
const SCALAR: Record<number, number> = { 0: 1, 1: 1, 2: 2, 3: 2, 4: 4, 5: 4, 6: 4, 7: 1, 10: 8, 11: 8, 12: 8 };

/**
 * Reads a file front to back through one small window. Headers hold whole vocabularies, tens of MB that nobody
 * needs here: they are stepped over, never kept. `ready` returns null when no waiting is needed, which is nearly always.
 */
class Scan {
  private readonly window = Buffer.allocUnsafe(1 << 16);
  private start: number;
  private length = 0;
  pos: number;
  private readonly f: fs.FileHandle;
  constructor(f: fs.FileHandle, from: number) { this.f = f; this.pos = this.start = from; }
  /** Make the next n bytes (at most 64K) readable. */
  ready(n: number): Promise<void> | null { return this.pos >= this.start && this.pos + n <= this.start + this.length ? null : this.fill(n); }
  private async fill(n: number): Promise<void> {
    this.start = this.pos;
    this.length = 0;
    while (this.length < n) {
      const { bytesRead } = await this.f.read(this.window, this.length, this.window.length - this.length, this.start + this.length);
      if (!bytesRead) throw new Truncated();
      this.length += bytesRead;
    }
  }
  private take(n: number) { const at = this.pos - this.start; this.pos += n; return at; }
  u32() { return this.window.readUInt32LE(this.take(4)); }
  u64() { return Number(this.window.readBigUInt64LE(this.take(8))); }
  i32() { return this.window.readInt32LE(this.take(4)); }
  /** The argument is read first: `pos += u64()` would add to the position from before that read. */
  skip(n: number) { this.pos += n; }
  text(n: number) { const at = this.take(n); return this.window.toString("utf8", at, at + n); }
  /** What is left of the window, at least one byte after ready(1). */
  rest(): Buffer { const at = this.pos - this.start, r = this.window.subarray(at, this.length); this.pos += r.length; return r; }
}
class Truncated extends Error {}

/** The first `max` bytes of a string; the rest is skipped. */
async function str(r: Scan, max = 1024): Promise<string> {
  const w = r.ready(8); if (w) await w;
  const n = r.u64(), end = r.pos + n, keep = Math.min(n, max);
  const v = r.ready(keep); if (v) await v;
  const text = r.text(keep);
  r.pos = end;
  return text;
}

async function value(r: Scan, type: number): Promise<unknown> {
  if (type === 8) return str(r);
  if (type === 9) {
    const w = r.ready(12); if (w) await w;
    const t = r.u32(), n = r.u64();
    if (SCALAR[t]) r.pos += SCALAR[t] * n;
    else if (t === 8) for (let i = 0; i < n; i++) { const v = r.ready(8); if (v) await v; r.skip(r.u64()); }
    else for (let i = 0; i < n; i++) await value(r, t);
    return undefined;
  }
  const size = SCALAR[type];
  if (!size) throw new Error(t`unknown GGUF type`);
  const w = r.ready(size); if (w) await w;
  if (type === 4) return r.u32();
  if (type === 5) return r.i32();
  if (type === 10) return r.u64();
  r.pos += size;
  return undefined;
}

async function open<T>(file: string, use: (f: fs.FileHandle) => Promise<T>): Promise<T> {
  const f = await fs.open(file, "r");
  try { return await use(f); } finally { await f.close(); }
}

const head = (file: string, bytes: number) => open(file, async (f) => {
  const b = Buffer.alloc(bytes), { bytesRead } = await f.read(b, 0, bytes, 0);
  return b.subarray(0, bytesRead);
});

/** Metadata of a GGUF, and where its data must end; null when the file ends before they do. */
async function readGguf(file: string, size: number) {
  return open(file, async (f) => {
    const r = new Scan(f, 4);
    try {
      await r.ready(20);
      const version = r.u32();
      if (version < 2) throw new Error(t`GGUF version ${version} is not supported`);
      const tensors = r.u64(), count = r.u64(), meta = new Map<string, unknown>();
      for (let i = 0; i < count; i++) {
        const k = await str(r), w = r.ready(4); if (w) await w;
        const v = await value(r, r.u32());
        if (v !== undefined && /^general\.(architecture|alignment|license)$|^audiocpp\.model_spec\.family$|\.(context_length|expert_count)$/.test(k) && meta.size < 64) meta.set(k, v);
        if (r.pos > size) return null;
      }
      let last = 0;
      const reader = new FamilyReader();
      for (let i = 0; i < tensors; i++) {
        const name = await str(r, 96);
        let w = r.ready(4); if (w) await w;
        const dims = r.u32();
        if (dims > 8) throw new Error(t`invalid tensor description`);
        w = r.ready(8 * dims + 12); if (w) await w;
        let count = 1;
        const shape: number[] = [];
        for (let d = 0; d < dims; d++) { const n = r.u64(); shape.push(n); count *= n; }
        reader.see(name, shape);
        const block = BLOCK[r.u32()];
        // A type this version does not know still needs at least one byte.
        last = Math.max(last, r.u64() + (block ? Math.ceil(count / block[0]) * block[1] : Math.min(count, 1)));
      }
      if (r.pos > size) return null;
      const text = (k: string) => { const v = meta.get(k); return typeof v === "string" ? v : undefined; };
      const number = (k: string) => { const v = meta.get(k); return typeof v === "number" ? v : undefined; };
      const architecture = text("general.architecture");
      const align = number("general.alignment") || 32, family = reader.family(path.basename(file));
      return { dataEnd: last ? Math.ceil(r.pos / align) * align + last : r.pos, info: { architecture, ...(text("general.license") ? { license: text("general.license") } : {}), contextLength: number(`${architecture}.context_length`), moe: (number(`${architecture}.expert_count`) ?? 0) > 0, ...(family ? { family } : {}), ...(text("audiocpp.model_spec.family") ? { audio: text("audiocpp.model_spec.family") } : {}) } };
    } catch (e) { if (e instanceof Truncated) return null; throw e; }
  });
}

/** The numbers directly inside one top-level object of a JSON text, without building the rest of it. */
export class JsonNumbers {
  readonly found: Record<string, number> = {};
  done = false;
  private depth = 0; private inString = false; private escaped = false; private inside = false; private wantKey = false;
  private text: number[] = []; private key = ""; private number = "";
  private readonly object: string;
  constructor(object: string) { this.object = object; }

  private decode(): string {
    const raw = Buffer.from(this.text).toString("utf8");
    if (!raw.includes("\\")) return raw;
    try { return JSON.parse(`"${raw}"`); } catch { return raw; }
  }

  push(b: Uint8Array): void {
    for (let i = 0; i < b.length && !this.done; i++) {
      const c = b[i]!;
      if (this.inString) {
        if (this.escaped) this.escaped = false;
        else if (c === 0x5c) this.escaped = true;
        else if (c === 0x22) { this.inString = false; if (this.wantKey) { this.key = this.decode(); this.wantKey = false; } continue; }
        if (this.wantKey && this.text.length < 256) this.text.push(c);
        continue;
      }
      if (this.number && !(c >= 0x30 && c <= 0x39) && !/[-+.eE]/.test(String.fromCharCode(c))) {
        const n = Number(this.number);
        if (this.number.length < 64 && Number.isFinite(n) && !(this.key in this.found)) this.found[this.key] = n;
        this.number = "";
      }
      const here = this.depth === 1 || (this.depth === 2 && this.inside);
      if (c === 0x22) { this.inString = true; this.text.length = 0; }
      else if (c === 0x7b || c === 0x5b) {
        if (this.depth === 1 && c === 0x7b && this.key === this.object) this.inside = true;
        this.depth++;
        this.wantKey = c === 0x7b && (this.depth === 1 || (this.depth === 2 && this.inside));
      } else if (c === 0x7d || c === 0x5d) {
        this.depth--;
        if (this.inside && this.depth === 1) this.done = true;
        this.wantKey = false;
      } else if (c === 0x2c) this.wantKey = here;
      else if (this.inside && this.depth === 2 && !this.wantKey && (this.number || c === 0x2d || (c >= 0x30 && c <= 0x39))) { if (this.number.length < 64) this.number += String.fromCharCode(c); }
    }
  }
}

/** What a header said, until the file changes. One entry per file; `keepKnown` drops the rest. */
const known = new Map<string, { stamp: string; value: unknown }>();
async function once<T>(file: string, stamp: string, read: () => Promise<T>): Promise<T> {
  const k = known.get(file);
  if (k?.stamp === stamp) return k.value as T;
  const value = await read();
  known.set(file, { stamp, value });
  return value;
}
export function keepKnown(files: Iterable<string>): void {
  const dirs = new Set([...files].map((f) => path.dirname(f)));
  for (const f of known.keys()) if (!dirs.has(path.dirname(f))) known.delete(f);
}

/** A .basalt pack keeps its GGUF metadata as JSON in the "meta" section (64-byte header, then 128-byte section entries). */
async function basaltInfo(file: string, size: number): Promise<Pick<FileInfo, "architecture" | "contextLength" | "moe" | "parts">> {
  const b = await head(file, 65536), info: Pick<FileInfo, "architecture" | "contextLength" | "moe" | "parts"> = { parts: sections(b) };
  for (let i = 0, at = 64; i < b.readUInt32LE(12) && at + 128 <= b.length; i++, at += 128) {
    if (b.toString("latin1", at, at + 5) !== "meta\0") continue;
    const from = Number(b.readBigUInt64LE(at + 64)), end = from + Number(b.readBigUInt64LE(at + 72)), json = new JsonNumbers("gguf_kv");
    if (end > size) break;
    const find = (tail: string) => Object.entries(json.found).find(([k]) => k.endsWith(tail))?.[1];
    await open(file, async (f) => {
      const r = new Scan(f, from);
      while (!json.done && r.pos < end) { await r.ready(1); const left = end - r.pos; json.push(r.rest().subarray(0, left)); }
    });
    if (!json.done) break; // cut short: nothing in it can be trusted
    info.contextLength = find(".context_length");
    info.architecture = Object.keys(json.found).find((k) => k.endsWith(".context_length"))?.split(".")[0];
    const experts = find(".expert_count");
    if (experts !== undefined) info.moe = experts > 0;
    break;
  }
  return info;
}

/** What a .safetensors says of itself: its weights by name, and the picture size when its maker wrote it. */
async function safetensorsInfo(file: string, size: number): Promise<Pick<FileInfo, "family" | "resolution">> {
  return open(file, async (f) => {
    const n = Buffer.alloc(8);
    if ((await f.read(n, 0, 8, 0)).bytesRead < 8) return {};
    const length = Number(n.readBigUInt64LE());
    if (length < 2 || length > size - 8 || length > 32 << 20) return {};
    const b = Buffer.alloc(length);
    await f.read(b, 0, length, 8);
    const { __metadata__: meta, ...tensors } = JSON.parse(b.toString("utf8")), reader = new FamilyReader();
    for (const [name, t] of Object.entries<any>(tensors)) if (Array.isArray(t?.shape)) reader.see(name, [...t.shape].reverse());
    const said = String(meta?.["modelspec.resolution"] ?? "");
    return { family: reader.family(path.basename(file)), resolution: sizeProblem(said) ? undefined : said };
  });
}

const SHARD = /-(\d{5})-of-(\d{5})\.gguf$/i;

export async function inspect(file: string): Promise<FileInfo> {
  let size: number, stamp: string;
  try {
    const s = await fs.stat(file);
    if (!s.isFile()) return { sizeBytes: 0, problem: t`The path is not a file.` };
    size = s.size;
    stamp = `${s.size}-${s.mtimeMs}`;
  } catch { return { sizeBytes: 0, problem: t`File not found.` }; }

  const ext = path.extname(file).toLowerCase();
  try {
    if (ext === ".basalt") {
      const b = await head(file, 64);
      if (b.toString("latin1", 0, 8) !== "BASALTMF") return { sizeBytes: size, problem: t`Damaged file: invalid Basalt header.` };
      if (b.length < 64) return { sizeBytes: size, problem: t`Incomplete file: the header is cut short.` };
      const expected = b.readUInt32LE(8) === 2 ? Number(b.readBigUInt64LE(16)) : 0;
      if (expected > size) return { sizeBytes: size, problem: t`Incomplete file: the copy or download was interrupted.` };
      // Extra facts only: the engine itself decides whether the pack is good.
      return { sizeBytes: size, ...(await once(file, stamp, () => basaltInfo(file, size)).catch(() => ({}))) };
    }
    if (ext === ".gguf") {
      if ((await head(file, 4)).toString("latin1") !== "GGUF") return { sizeBytes: size, problem: t`Damaged file: invalid GGUF header.` };
      const parsed = await once(file, stamp, () => readGguf(file, size));
      if (!parsed) return { sizeBytes: size, problem: t`Incomplete file: the metadata is cut short.` };
      const info: FileInfo = { sizeBytes: size, ...parsed.info };
      if (parsed.dataEnd > size) info.problem = t`Incomplete file: the copy or download was interrupted.`;
      const shard = SHARD.exec(file);
      if (shard) {
        for (let i = 2; i <= Number(shard[2]); i++) {
          const part = file.replace(SHARD, `-${String(i).padStart(5, "0")}-of-${shard[2]}.gguf`);
          const s = await fs.stat(part).catch(() => null);
          if (!s?.isFile()) { info.problem = t`A part of the model is missing: ${path.basename(part)}`; break; }
          info.sizeBytes += s.size;
          const p = await once(part, `${s.size}-${s.mtimeMs}`, async () => (await head(part, 4)).toString("latin1") === "GGUF" ? readGguf(part, s.size) : null).catch(() => null);
          if (!p || p.dataEnd > s.size) { info.problem = t`A part of the model is incomplete: ${path.basename(part)}`; break; }
        }
      }
      return info;
    }
    if (ext === ".safetensors") return { sizeBytes: size, ...(await once(file, stamp, () => safetensorsInfo(file, size)).catch(() => ({}))) };
    if (ext === ".json") {
      if (size > 16 << 20) return { sizeBytes: size, problem: t`The configuration file is too large.` };
      // A Strata model names the engine that runs it.
      try { const exe = JSON.parse(await fs.readFile(file, "utf8"))?.exe; if (typeof exe === "string") return { sizeBytes: size, architecture: exe.split(/[\\/]/).pop() }; } catch { return { sizeBytes: size, problem: t`Damaged file: invalid JSON.` }; }
    }
    return { sizeBytes: size };
  } catch (e) {
    return { sizeBytes: size, problem: t`The file cannot be read: ${(e as Error).message}` };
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

/** The vision projector that belongs to a model: the only one beside the only model, or the one named after it. */
export async function findProjector(modelPath: string): Promise<string | undefined> {
  const dir = path.dirname(modelPath), names = await fs.readdir(dir).catch(() => [] as string[]);
  const found = names.filter((n) => /mmproj.*\.gguf$/i.test(n)).sort();
  if (!found.length) return undefined;
  const models = names.filter((n) => /\.gguf$/i.test(n) && !/mmproj/i.test(n) && Number(SHARD.exec(n)?.[1] ?? 1) === 1);
  const plain = (n: string) => n.toLowerCase().replace(/\.gguf$/, "").replace(/mmproj/, "").replace(/[-_.](f16|bf16|f32|q\d\w*)$/, "").replace(/^[-_.]+|[-_.]+$/g, "");
  const model = plain(path.basename(modelPath));
  const mine = models.length === 1 ? found[0] : found.find((n) => { const p = plain(n); return p.length > 2 && (model === p || model.startsWith(`${p}-`) || model.startsWith(`${p}.`) || model.startsWith(`${p}_`)); });
  return mine && path.join(dir, mine);
}
