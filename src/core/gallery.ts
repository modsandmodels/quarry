import { promises as fs } from "node:fs";
import path from "node:path";
import { UserError } from "./types.ts";
import { eachLimited, writeAtomic } from "./util.ts";

export interface PictureInfo {
  prompt: string; negative_prompt?: string; model: string; model_name: string; width: number; height: number; steps: number; cfg: number; seed: number;
  elapsed_s: number; created_at: string;
}
export interface Picture { name: string; bytes: number; created: number; info: Partial<PictureInfo> }

const NAME = /^[^/\\:*?"<>|\0]+\.png$/i;

/** A plain folder of PNG files, each with its details beside it as `file.png.json`. The files are the only record. */
export class Gallery {
  dir: string;
  /** Moves a file to the system's bin. Without one, deleting is for good. */
  trash: ((file: string) => Promise<void>) | null = null;
  constructor(dir: string) { this.dir = dir; }

  /** The file behind a name, or an error: names come from outside and must stay in the folder. */
  async file(name: unknown): Promise<string> {
    const file = typeof name === "string" && NAME.test(name) && !name.startsWith(".") ? path.join(this.dir, name) : null;
    if (!file || !(await fs.lstat(file).then((s) => s.isFile(), () => false))) throw new UserError("Immagine non trovata.", 404);
    return file;
  }

  async list(): Promise<Picture[]> {
    const names = (await fs.readdir(this.dir).catch((e) => { if (e.code === "ENOENT") return [] as string[]; throw e; })).filter((n) => NAME.test(n) && !n.startsWith("."));
    const all = await eachLimited(names, 16, async (name): Promise<Picture | null> => {
      const file = path.join(this.dir, name), s = await fs.lstat(file).catch(() => null);
      if (!s?.isFile()) return null;
      const info = await fs.readFile(`${file}.json`, "utf8").then(JSON.parse).catch(() => null);
      const at = Date.parse(info?.created_at);
      return { name, bytes: s.size, created: Number.isFinite(at) ? at : s.mtimeMs, info: info && typeof info === "object" && !Array.isArray(info) ? info : {} };
    });
    return all.filter((p): p is Picture => p !== null).sort((a, b) => b.created - a.created || b.name.localeCompare(a.name));
  }

  async save(png: Buffer, info: PictureInfo): Promise<string> {
    if (png.length < 8 || png.readUInt32BE(0) !== 0x89504e47) throw new UserError("Il motore non ha restituito un'immagine PNG.", 502);
    await fs.mkdir(this.dir, { recursive: true });
    const d = new Date(info.created_at), two = (n: number) => String(n).padStart(2, "0");
    const base = `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}_${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}_${info.seed}`;
    for (let n = 1; ; n++) {
      const name = `${base}${n > 1 ? `_${n}` : ""}.png`, file = path.join(this.dir, name);
      if (await fs.lstat(file).then(() => true, () => false)) continue;
      await writeAtomic(file, png);
      await writeAtomic(`${file}.json`, JSON.stringify(info, null, 2) + "\n");
      return name;
    }
  }

  /** Every name is checked before the first file goes. */
  async remove(names: unknown): Promise<number> {
    if (!Array.isArray(names) || !names.length) throw new UserError("Indica le immagini da eliminare.");
    const files = await Promise.all([...new Set(names)].map((n) => this.file(n)));
    const drop = this.trash ?? ((f: string) => fs.rm(f));
    for (const f of files) {
      await drop(f);
      if (await fs.lstat(`${f}.json`).then((s) => s.isFile(), () => false)) await drop(`${f}.json`);
    }
    return files.length;
  }
}
