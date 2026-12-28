import { promises as fs } from "node:fs";
import path from "node:path";
import { UserError } from "./types.ts";
import { isWav } from "./wav.ts";
import { eachLimited, writeAtomic } from "./util.ts";
import { t } from "./i18n.ts";

export interface PictureInfo {
  /** What was asked: a description, or for an edit the change. For a picture brought in, its file name. */
  prompt: string; negative_prompt?: string; model: string; model_name: string; width: number; height: number; steps?: number; cfg?: number; seed?: number;
  elapsed_s?: number; created_at: string;
  /** For an edit: the picture it was made from, and the first one of the series. */
  edited_from?: string; original?: string; /** Made from a smaller copy of it. */ fast?: boolean;
}
export interface Item<I> { name: string; dir: string; bytes: number; created: number; info: Partial<I> }
export type Picture = Item<PictureInfo>;

/** What a gallery holds. */
export interface Sort { ext: string; valid(b: Buffer): boolean; wrong: string; missing: string; none: string }

const details = (file: string): Promise<any> => fs.readFile(`${file}.json`, "utf8").then(JSON.parse).then((v) => (v && typeof v === "object" && !Array.isArray(v) ? v : null), () => null);

/** A picture chosen for editing. */
export interface Source { file: string; name: string; original: string; width: number; height: number; /** Read a smaller copy: quicker, at the cost of fine detail. */ fast?: boolean }

export const isPng = (b: Buffer): boolean => b.length >= 8 && b.readUInt32BE(0) === 0x89504e47;

export const PICTURES: Sort = { ext: "png", valid: isPng, get wrong() { return t`The engine did not return a PNG image.`; }, get missing() { return t`Image not found.`; }, get none() { return t`Say which images to delete.`; } };
export const SOUNDS: Sort = { ext: "wav", valid: isWav, get wrong() { return t`The engine did not return a WAV recording.`; }, get missing() { return t`Recording not found.`; }, get none() { return t`Say which recordings to delete.`; } };

/** A folder the user chose: it must be there already, so that an unplugged disk is not mistaken for an empty one. */
export async function usableDir(dir: unknown): Promise<string> {
  if (typeof dir !== "string" || !path.isAbsolute(dir)) throw new UserError(t`Give the full path of the folder.`);
  const p = path.resolve(dir);
  if (!(await fs.stat(p).then((s) => s.isDirectory(), () => false))) throw new UserError(t`Folder not found: ${p}`);
  if (!(await fs.access(p, fs.constants.W_OK).then(() => true, () => false))) throw new UserError(t`Cannot write in ${p}.`);
  return p;
}

/**
 * Plain folders of pictures or recordings, each with its details beside it as `file.png.json`. The files are the only
 * record. In the folders the user chose, which can hold anything, only what was made here counts.
 */
export class Gallery<I extends { created_at: string; seed?: number } = PictureInfo> {
  dir: string;
  /** Moves a file to the system's bin. Without one, deleting is for good. */
  trash: ((file: string) => Promise<void>) | null = null;
  private readonly chosen: () => { dir: string | null; seen: string[] };
  private readonly sort: Sort;
  constructor(dir: string, chosen: () => { dir: string | null; seen: string[] } = () => ({ dir: null, seen: [] }), sort = PICTURES) { this.dir = dir; this.chosen = chosen; this.sort = sort; }
  private named(n: string): boolean { return /^[^/\\:*?"<>|\0]+$/.test(n) && !n.startsWith(".") && n.toLowerCase().endsWith(`.${this.sort.ext}`); }

  /** Where the next one goes. */
  get target(): string { return this.chosen().dir ?? this.dir; }
  private folders(): string[] { const c = this.chosen(); return [...new Set([this.dir, ...(c.dir ? [c.dir] : []), ...c.seen])]; }
  private async mine(file: string): Promise<boolean> {
    if (!(await fs.lstat(file).then((s) => s.isFile(), () => false))) return false;
    return path.dirname(file) === path.resolve(this.dir) || typeof (await details(file))?.model === "string";
  }

  /** The file behind a name, or an error: names come from outside and must stay in the folder. */
  async file(name: unknown): Promise<string> {
    if (typeof name === "string" && this.named(name))
      for (const d of this.folders()) { const file = path.join(d, name); if (await this.mine(file)) return file; }
    throw new UserError(this.sort.missing, 404);
  }

  /** A picture to be edited: its real size is in the file, whatever its details say. */
  async source(name: unknown): Promise<Source> {
    const file = await this.file(name), info = await details(file), head = Buffer.alloc(24), f = await fs.open(file);
    try { await f.read(head, 0, 24, 0); } finally { await f.close(); }
    const width = head.readUInt32BE(16), height = head.readUInt32BE(20);
    if (!isPng(head) || !width || !height) throw new UserError(t`The image is damaged.`);
    return { file, name: path.basename(file), original: typeof info?.original === "string" ? info.original : path.basename(file), width, height };
  }

  async list(): Promise<Item<I>[]> {
    const taken = new Set<string>(), files: string[] = [];
    for (const d of this.folders()) {
      // A chosen folder can be on a disk that is away: its pictures come back with it.
      const names = await fs.readdir(d).catch((e) => { if (d !== this.dir || e.code === "ENOENT") return [] as string[]; throw e; }), all = new Set(names);
      for (const n of names) {
        if (!this.named(n) || taken.has(n) || (d !== this.dir && !all.has(`${n}.json`))) continue;
        if (d !== this.dir && !(await this.mine(path.join(d, n)))) continue;
        taken.add(n); files.push(path.join(d, n));
      }
    }
    const all = await eachLimited(files, 16, async (file): Promise<Item<I> | null> => {
      const s = await fs.lstat(file).catch(() => null);
      if (!s?.isFile()) return null;
      const info = await details(file), at = Date.parse(info?.created_at);
      return { name: path.basename(file), dir: path.dirname(file), bytes: s.size, created: Number.isFinite(at) ? at : s.mtimeMs, info: info ?? {} };
    });
    return all.filter((p): p is Item<I> => p !== null).sort((a, b) => b.created - a.created || b.name.localeCompare(a.name));
  }

  async save(data: Buffer, info: I, dir = this.dir): Promise<string> {
    if (!this.sort.valid(data)) throw new UserError(this.sort.wrong, 502);
    if (dir === this.dir) await fs.mkdir(dir, { recursive: true }); else await usableDir(dir);
    const d = new Date(info.created_at), two = (n: number) => String(n).padStart(2, "0");
    const base = `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}_${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}_${info.seed ?? "importata"}`;
    for (let n = 1; ; n++) {
      const name = `${base}${n > 1 ? `_${n}` : ""}.${this.sort.ext}`, file = path.join(dir, name);
      // One name, one file, across all folders.
      if ((await Promise.all([...new Set([dir, ...this.folders()])].map((d) => fs.lstat(path.join(d, name)).then(() => true, () => false)))).some(Boolean)) continue;
      await writeAtomic(file, data);
      await writeAtomic(`${file}.json`, JSON.stringify(info, null, 2) + "\n");
      return name;
    }
  }

  /** Every name is checked before the first file goes. */
  async remove(names: unknown): Promise<number> {
    if (!Array.isArray(names) || !names.length) throw new UserError(this.sort.none);
    const files = await Promise.all([...new Set(names)].map((n) => this.file(n)));
    const drop = this.trash ?? ((f: string) => fs.rm(f));
    for (const f of files) {
      await drop(f);
      if (await fs.lstat(`${f}.json`).then((s) => s.isFile(), () => false)) await drop(`${f}.json`);
    }
    return files.length;
  }
}
