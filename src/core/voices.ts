import { promises as fs } from "node:fs";
import path from "node:path";
import { UserError } from "./types.ts";
import { writeAtomic } from "./util.ts";
import { t } from "./i18n.ts";

/** The audio.cpp family that times the words of a recording. */
export const ALIGNER = "qwen3_forced_aligner";

export interface SpeechTraits {
  /** Languages it speaks, with the names the aligner wants. */
  languages: Record<string, string>;
  session?: Record<string, string>;
  /** The name it gives to the number of layers whose experts stay in RAM. */
  moe?: string;
  /** Sent with every request. */
  options?: Record<string, number>;
  /** Reads [stage directions] and acts them out. The others would say them aloud, so they never see them. */
  cues?: true;
  /**
   * Its pace follows the recording of the voice, only slower. The recording is played to it this much faster, so that
   * at speed 1 a voice talks as in its recording, whatever the model.
   */
  pace?: number;
  /** How much slower than the others it speaks when it makes up a voice: the recording kept is that much faster. */
  drawl?: number;
}

/** Voice models Quarry knows how to drive, by audio.cpp family. The options differ from one to the next: see docs/models of audio.cpp. */
export const SPEECH: Record<string, SpeechTraits> = {
  ming3_tts: {
    languages: { en: "English", de: "German", es: "Spanish", fr: "French", ja: "Japanese", ko: "Korean", zh: "Chinese" },
    // With the cache on, the same voice and seed do not give the same recording twice.
    session: { "ming3_tts.reference_cache": "false" },
  },
  fish_drama3: {
    languages: { en: "English", it: "Italian", de: "German", es: "Spanish", fr: "French", ja: "Japanese", ko: "Korean", pt: "Portuguese", zh: "Chinese" },
    moe: "moe_cpu_expert_layers",
    // Longer pieces than usual, or a direction would be forgotten at the next one; short enough for its memory.
    options: { text_chunk_size: 400, max_tokens: 1536 },
    cues: true,
    // Measured on seven texts with seven voices against Ming: 0.98 times its length on average, 0.90 to 1.19.
    pace: 1.6,
    // The same words take it 8.9 s on average in 18 new voices, and Ming 7.55 s in 8.
    drawl: 1.18,
  },
};

/** A voice made from a description. The recording is the voice: every later one is asked to sound like it. */
export interface Voice { id: string; name: string; description: string; /** What the recording says. */ text: string; seed: number; language: string; model: string; created_at: string }

/** Said by every new voice: long enough to hold its tone, short enough to leave the model room for the rest. */
export const SAMPLE = "Good evening. I was not expecting anyone today, so take your time. The room is ready, and the evening is quiet.";

/** The words to be said, without the stage directions. */
export const spoken = (text: string): string => text.replace(/\[[^\]\n]*\]|<\/?(?:whisper|emphasis|soft|fast|slow|stress|forceful)>/g, " ").replace(/[^\S\n]+/g, " ").trim();

const ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;

/** A voice that comes with Quarry: the same for every model. */
export interface Included { id: string; name: string; text: string; file: string }

export class Voices {
  list: Voice[] = [];
  included: Included[] = [];
  /** Where those are. The app and the command line each know. */
  shipped: string | null = null;
  readonly dir: string;
  constructor(dir: string) { this.dir = dir; }

  /** Changes, one after the other: two voices of the same name must not end up in the same files. */
  private line: Promise<unknown> = Promise.resolve();
  private alone<T>(f: () => Promise<T>): Promise<T> { const next = this.line.then(f); this.line = next.catch(() => {}); return next; }

  /** Recordings being played to a model. One left here belonged to a Quarry that was killed. */
  get pace(): string { return path.join(this.dir, "pace"); }
  async sweep(): Promise<void> { await fs.rm(this.pace, { recursive: true, force: true }).catch(() => {}); }

  async load(): Promise<void> {
    const names = await fs.readdir(this.dir).catch(() => [] as string[]), out: Voice[] = [];
    for (const n of names) {
      const id = n.replace(/\.json$/, "");
      if (id === n || !ID.test(id) || !names.includes(`${id}.wav`)) continue;
      const v = await fs.readFile(path.join(this.dir, n), "utf8").then(JSON.parse).catch(() => null);
      if (v && [v.name, v.text, v.description].every((x) => typeof x === "string")) out.push({ ...v, id });
    }
    this.list = out.sort((a, b) => a.name.localeCompare(b.name));
    const own = this.shipped;
    if (own && !this.included.length) this.included = (await Promise.all((await fs.readdir(own).catch(() => [] as string[])).filter((n) => n.endsWith(".json")).sort().map(async (n) => ({ ...JSON.parse(await fs.readFile(path.join(own, n), "utf8")), id: n.slice(0, -5), file: path.join(own, n.replace(/json$/, "wav")) }) as Included)));
  }

  file(id: string): string { return path.join(this.dir, `${id}.wav`); }

  add(wav: Buffer, v: Omit<Voice, "id" | "created_at">): Promise<Voice> { return this.alone(() => this.adding(wav, v)); }
  private async adding(wav: Buffer, v: Omit<Voice, "id" | "created_at">): Promise<Voice> {
    const name = v.name.trim().slice(0, 80);
    if (!name) throw new UserError(t`Give the voice a name.`);
    if (this.list.some((x) => x.name.toLowerCase() === name.toLowerCase())) throw new UserError(t`There is already a voice called "${name}".`, 409);
    const base = name.toLowerCase().normalize("NFD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48) || "voce";
    let id = base;
    for (let n = 2; [...this.list, ...this.included].some((x) => x.id === id); n++) id = `${base}-${n}`;
    const voice: Voice = { ...v, id, name, created_at: new Date().toISOString() };
    await fs.mkdir(this.dir, { recursive: true });
    await writeAtomic(this.file(id), wav);
    await writeAtomic(path.join(this.dir, `${id}.json`), JSON.stringify(voice, null, 2) + "\n");
    await this.load();
    return voice;
  }

  remove(id: unknown): Promise<void> { return this.alone(() => this.removing(id)); }
  private async removing(id: unknown): Promise<void> {
    if (!this.list.some((v) => v.id === id)) throw new UserError(t`Voice not found.`, 404);
    for (const ext of ["json", "wav"]) await fs.rm(path.join(this.dir, `${id}.${ext}`), { force: true });
    await this.load();
  }
}
