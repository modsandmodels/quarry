import { promises as fs } from "node:fs";
import path from "node:path";
import { UserError } from "./types.ts";
import { writeAtomic } from "./util.ts";

/** The audio.cpp family that times the words of a recording. */
export const ALIGNER = "qwen3_forced_aligner";

export interface SpeechTraits {
  /** Languages it speaks, with the names the aligner wants. */
  languages: Record<string, string>;
  /** Voices that come with the model. */
  builtin: { id: string; name: string }[];
  session?: Record<string, string>;
}

/** Voice models Quarry knows how to drive, by audio.cpp family. The options differ from one to the next: see docs/models of audio.cpp. */
export const SPEECH: Record<string, SpeechTraits> = {
  ming3_tts: {
    languages: { en: "English", de: "German", es: "Spanish", fr: "French", ja: "Japanese", ko: "Korean", zh: "Chinese" },
    builtin: [{ id: "UK_George", name: "George, britannico" }, { id: "US_James", name: "James, americano" }, { id: "UK_Charlotte", name: "Charlotte, britannica" }, { id: "US_Emma", name: "Emma, americana" }],
    // With the cache on, the same voice and seed do not give the same recording twice.
    session: { "ming3_tts.reference_cache": "false" },
  },
};

/** A voice made from a description. The recording is the voice: every later one is asked to sound like it. */
export interface Voice { id: string; name: string; description: string; /** What the recording says. */ text: string; seed: number; language: string; model: string; created_at: string }

/** Said by every new voice: long enough to hold its tone, short enough to leave the model room for the rest. */
export const SAMPLE = "Good evening. I was not expecting anyone today, so take your time. The room is ready, and the evening is quiet.";

const ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;

export class Voices {
  list: Voice[] = [];
  readonly dir: string;
  constructor(dir: string) { this.dir = dir; }

  async load(): Promise<void> {
    const names = await fs.readdir(this.dir).catch(() => [] as string[]), out: Voice[] = [];
    for (const n of names) {
      const id = n.replace(/\.json$/, "");
      if (id === n || !ID.test(id) || !names.includes(`${id}.wav`)) continue;
      const v = await fs.readFile(path.join(this.dir, n), "utf8").then(JSON.parse).catch(() => null);
      if (v && [v.name, v.text, v.description].every((x) => typeof x === "string")) out.push({ ...v, id });
    }
    this.list = out.sort((a, b) => a.name.localeCompare(b.name));
  }

  file(id: string): string { return path.join(this.dir, `${id}.wav`); }

  async add(wav: Buffer, v: Omit<Voice, "id" | "created_at">): Promise<Voice> {
    const name = v.name.trim().slice(0, 80);
    if (!name) throw new UserError("Dai un nome alla voce.");
    if (this.list.some((x) => x.name.toLowerCase() === name.toLowerCase())) throw new UserError(`Esiste già una voce di nome "${name}".`, 409);
    const base = name.toLowerCase().normalize("NFD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48) || "voce";
    let id = base;
    for (let n = 2; this.list.some((x) => x.id === id); n++) id = `${base}-${n}`;
    const voice: Voice = { ...v, id, name, created_at: new Date().toISOString() };
    await fs.mkdir(this.dir, { recursive: true });
    await writeAtomic(this.file(id), wav);
    await writeAtomic(path.join(this.dir, `${id}.json`), JSON.stringify(voice, null, 2) + "\n");
    await this.load();
    return voice;
  }

  async remove(id: unknown): Promise<void> {
    if (!this.list.some((v) => v.id === id)) throw new UserError("Voce non trovata.", 404);
    for (const ext of ["json", "wav"]) await fs.rm(path.join(this.dir, `${id}.${ext}`), { force: true });
    await this.load();
  }
}
