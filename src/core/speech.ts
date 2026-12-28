import { randomInt, randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import http from "node:http";
import path from "node:path";
import type { Lease } from "./engine.ts";
import type { Quarry } from "./quarry.ts";
import { type Model, UserError } from "./types.ts";
import { writeAtomic } from "./util.ts";
import { SAMPLE, SPEECH, spoken, type Voice } from "./voices.ts";
import { readWav, seconds, stretch, writeWav } from "./wav.ts";

export interface Word { word: string; start: number; end: number }
export interface SoundInfo {
  text: string; voice: string; voice_name: string; model: string; model_name: string; language: string; seed: number; speed: number;
  duration_s: number; elapsed_s: number; created_at: string; /** When each word is said, in seconds. */ words?: Word[];
}
export interface Speaking { id: number; model: string; text: string; /** The recording being made, from 1. */ take: number; takes: number; since: number; cancelling: boolean }
export interface SpeechResult { id: number; names: string[]; files: string[]; error: string | null; note: string | null }
interface Wanted { model: Model; text: string; language: string; seed: number; speed: number; voice: { id: string; name: string; saved: Voice | null } }

const MAX_TEXT = 5000;

function seedOf(seed: unknown = randomInt(2 ** 31)): number {
  if (!Number.isSafeInteger(seed) || (seed as number) < 0 || (seed as number) > 2 ** 31) throw new UserError("Il seme deve essere un numero intero tra 0 e 2147483648.");
  return seed as number;
}

/** One request to the engine. No time limit of its own: a long text takes what it takes. */
function post(lease: Lease, route: string, type: string, body: Buffer, signal?: AbortSignal): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const died = () => reject(new UserError(signal?.aborted ? "Richiesta annullata." : `${lease.backend.name} si è chiuso durante la generazione. Guarda il log in Attività.`, 502));
    const req = http.request(lease.baseUrl + route, { method: "POST", agent: false, signal: signal ? AbortSignal.any([lease.signal, signal]) : lease.signal, headers: { "content-type": type, "content-length": body.length } }, (r) => {
      const parts: Buffer[] = [];
      r.on("data", (d) => parts.push(d));
      r.on("error", died);
      r.on("end", () => {
        const all = Buffer.concat(parts);
        if (r.statusCode === 200) return resolve(all);
        let why = "";
        try { why = JSON.parse(all.toString("utf8")).error?.message ?? ""; } catch { /* not JSON */ }
        reject(new UserError(why || `Errore ${r.statusCode} dal motore`, 502));
      });
    });
    req.on("error", died);
    req.end(body);
  });
}

function form(fields: Record<string, string>, wav: Buffer): { type: string; body: Buffer } {
  const mark = `quarry${randomInt(2 ** 47).toString(36)}`, head = (name: string, extra = "") => `--${mark}\r\ncontent-disposition: form-data; name="${name}"${extra}\r\n`;
  return { type: `multipart/form-data; boundary=${mark}`, body: Buffer.concat([
    Buffer.from(Object.entries(fields).map(([k, v]) => `${head(k)}\r\n${v}\r\n`).join("") + `${head("file", '; filename="voice.wav"')}content-type: audio/wav\r\n\r\n`), wav, Buffer.from(`\r\n--${mark}--\r\n`)]) };
}

/**
 * Where the voice seems to have skipped part of the text. The aligner always places every word: those never said end
 * up squeezed one after the other in its shortest step, 80 ms. In good recordings no more than three in a row do.
 */
export function skipped(words: Word[], speed = 1): string | null {
  let run = 0;
  for (const [i, w] of words.entries()) {
    run = (w.end - w.start) * speed <= 0.085 ? run + 1 : 0;
    if (run === 5) return words.slice(i - 4, i + 1).map((x) => x.word).join(" ");
  }
  return null;
}

/** Reads texts aloud, one job at a time, and keeps the recordings whether or not a window is open. */
export class Speaker {
  current: Speaking | null = null;
  last: SpeechResult | null = null;
  /** Goes up when the folder's contents change. */
  version = 0;
  private readonly q: Quarry;
  private count = 0;
  private stop = false;
  private work: Promise<unknown> = Promise.resolve();
  constructor(q: Quarry) { this.q = q; }

  private model(id: unknown): Model {
    const model = id === undefined || id === null || id === "" ? this.q.models.find((m) => m.kind === "speech" && !m.problem) : this.q.models.find((m) => m.id === id);
    if (!model) throw new UserError(id ? "Modello non trovato." : "Aggiungi prima un modello per la voce.", 404);
    if (model.kind !== "speech") throw new UserError(`${model.name} non genera voci.`);
    if (model.problem) throw new UserError(`${model.name}: ${model.problem}`, 422);
    return model;
  }

  /** What was asked, checked and completed. Nothing is generated yet. */
  private wanted(b: any): Wanted {
    const model = this.model(b.model), traits = SPEECH[model.speech!.family]!, text = typeof b.text === "string" ? b.text.trim() : "";
    if (!spoken(text)) throw new UserError("Scrivi il testo da leggere.");
    if (text.length > MAX_TEXT) throw new UserError(`Il testo può avere al massimo ${MAX_TEXT} caratteri.`);
    const speed = b.speed ?? 1, language = b.language ?? "en", seed = seedOf(b.seed);
    if (typeof speed !== "number" || !(speed >= 0.5 && speed <= 2)) throw new UserError("La velocità deve essere tra 0,5 e 2.");
    if (typeof language !== "string" || !Object.hasOwn(traits.languages, language)) throw new UserError(`${model.name} parla solo: ${Object.keys(traits.languages).join(", ")}.`);
    const saved = this.q.voices.list, id = b.voice || (saved[0] ?? traits.builtin[0])?.id;
    if (!id) throw new UserError(`${model.name} non ha voci sue: creane prima una dalla descrizione.`);
    const own = saved.find((v) => v.id === id), built = traits.builtin.find((v) => v.id === id);
    if (!own && !built) throw new UserError(`Voce "${id}" non trovata. Disponibili: ${[...saved, ...traits.builtin].map((v) => v.id).join(", ")}.`, 404);
    return { model, text, language, seed, speed, voice: { id, name: (own ?? built)!.name, saved: own ?? null } };
  }

  /**
   * The recording of a voice that comes with the model, made the first time it is used. Asked for by name in every
   * request, those voices skip whole sentences (40 words wrong in 16 texts of about 60); as a recording to follow, none did.
   */
  private async included(lease: Lease, w: Wanted, signal?: AbortSignal): Promise<string> {
    const file = path.join(this.q.voices.dir, "included", `${w.model.id}-${w.voice.id}.wav`);
    if (await fs.access(file).then(() => true, () => false)) return file;
    const wav = await post(lease, "/v1/audio/speech", "application/json", Buffer.from(JSON.stringify({ model: "voice", input: SAMPLE, language: "en", seed: 1, options: { template_name: "ip", voice_id: w.voice.id } })), signal);
    readWav(wav);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await writeAtomic(file, wav);
    return file;
  }

  /** `plain` is what the engine said; `wav` is that, `rate` times faster. */
  private async say(lease: Lease, w: Wanted, signal?: AbortSignal): Promise<{ wav: Buffer; plain: Buffer; rate: number }> {
    const v = w.voice.saved, { pace, cues, options } = SPEECH[w.model.speech!.family]!, file = v ? this.q.voices.file(v.id) : await this.included(lease, w, signal);
    // A model that follows the pace of the recording is given a faster one: it then acts faster, and what it says is
    // left as it is. Beyond twice as fast a recording is no longer clear, and the rest is done afterwards.
    const lead = pace ? Math.min(2, pace * w.speed) : 1, rate = pace ? (pace * w.speed) / lead : w.speed, own = lead === 1 ? null : path.join(this.q.voices.dir, "included", `${randomUUID()}.wav`);
    try {
      if (own) { await fs.mkdir(path.dirname(own), { recursive: true }); await fs.writeFile(own, writeWav(stretch(readWav(await fs.readFile(file)), lead))); }
      const plain = await post(lease, "/v1/audio/speech", "application/json", Buffer.from(JSON.stringify({ model: "voice", input: cues ? w.text : spoken(w.text), language: w.language, seed: w.seed, voice_ref: own ?? file, reference_text: v?.text ?? SAMPLE, ...(options ? { options } : {}) })), signal);
      return { wav: writeWav(stretch(readWav(plain), rate)), plain, rate };
    } finally { if (own) await fs.rm(own, { force: true }); }
  }

  /** One recording, not kept: for programs that speak OpenAI's language. */
  async once(b: any, signal: AbortSignal): Promise<Buffer> {
    const w = this.wanted(b), lease = await this.q.engine.acquire(w.model.id, signal);
    try { return (await this.say(lease, w, signal)).wav; } finally { lease.release(); }
  }

  /** A voice from its description. The same description and seed give the same voice. */
  private async invent(b: any, signal?: AbortSignal): Promise<{ wav: Buffer; seed: number; description: string; model: Model }> {
    const model = this.model(b.model), description = typeof b.description === "string" ? b.description.trim() : "";
    if (!description) throw new UserError("Descrivi la voce.");
    if (description.length > 600) throw new UserError("La descrizione può avere al massimo 600 caratteri.");
    const seed = seedOf(b.seed), { cues, drawl = 1 } = SPEECH[model.speech!.family]!, lease = await this.q.engine.acquire(model.id, signal);
    try {
      const wav = await post(lease, "/v1/audio/speech", "application/json", Buffer.from(JSON.stringify({ model: "voice", language: "en", seed, ...(cues ? { input: `[${description.replace(/[[\]\s]+/g, " ").trim()}] ${SAMPLE}` } : { input: SAMPLE, options: { template_name: "voice_design", instruct: description } }) })), signal);
      const heard = readWav(wav);
      return { wav: drawl === 1 ? wav : writeWav(stretch(heard, drawl)), seed, description, model };
    } finally { lease.release(); }
  }
  preview(b: any, signal: AbortSignal) { return this.invent(b, signal); }
  async createVoice(b: any): Promise<Voice> {
    if (typeof b.name !== "string" || !b.name.trim()) throw new UserError("Dai un nome alla voce.");
    const { wav, seed, description, model } = await this.invent(b), v = await this.q.voices.add(wav, { name: b.name, description, text: SAMPLE, seed, language: "en", model: model.id });
    this.q.changed();
    return v;
  }

  /** Starts at once and settles when every recording is on the disk. `dir`: a folder for these only, already checked. */
  speak(b: any, dir?: string): Promise<SpeechResult> {
    if (this.current) throw new UserError("Sto già generando una voce.", 409);
    const w = this.wanted(b), takes = b.takes ?? 1;
    if (!Number.isInteger(takes) || takes < 1 || takes > 8) throw new UserError("Le versioni devono essere tra 1 e 8.");
    const id = ++this.count, names: string[] = [];
    this.last = null; this.stop = false;
    this.current = { id, model: w.model.id, text: w.text, take: 1, takes, since: Date.now(), cancelling: false };
    this.q.changed();
    const settle = async (error: string | null, note: string | null): Promise<SpeechResult> => {
      const files = await Promise.all(names.map((n) => this.q.sounds.file(n).catch(() => n)));
      return this.last = { id, names, files, error, note };
    };
    const work = this.run(w, takes, names, dir).then((note) => settle(null, note), (e) => settle(this.stop ? null : (e as Error).message, null)).finally(() => { this.current = null; this.q.changed(); });
    this.work = work;
    return work;
  }

  /** The recording under way cannot be interrupted: it is finished and thrown away. */
  cancel(): void {
    if (!this.current) return;
    this.stop = true;
    this.current = { ...this.current, cancelling: true };
    const e = this.q.engine.state;
    if (e.status === "loading" && e.model === this.current.model && e.waiting === 0) void this.q.engine.unload().catch(() => {});
    this.q.changed();
  }

  async close(): Promise<void> { this.stop = true; await this.work; }

  private async run(w: Wanted, takes: number, names: string[], once?: string): Promise<string | null> {
    const lease = await this.q.engine.acquire(w.model.id), shelf = this.q.sounds, notes = new Set<string>();
    try {
      for (let i = 0; i < takes && !this.stop; i++) {
        this.current = { ...this.current!, take: i + 1 };
        this.q.changed();
        // The next versions come from the next seeds, so that each can be made again on its own.
        const began = Date.now(), one = { ...w, seed: (w.seed + i) % 2 ** 31 }, { wav, plain, rate } = await this.say(lease, one);
        if (this.stop) break;
        const words = lease.model.options.aligner ? await this.words(lease, one, plain, rate).catch((e) => { notes.add(`Non ho i tempi delle parole: ${(e as Error).message}`); return undefined; }) : undefined;
        const lost = words && skipped(words, w.speed);
        if (lost) notes.add(`Con il seme ${one.seed} forse mancano delle parole, vicino a "${lost}": riascolta o prova un altro seme.`);
        const info: SoundInfo = {
          text: w.text, voice: w.voice.id, voice_name: w.voice.name, model: w.model.id, model_name: w.model.name, language: w.language, seed: one.seed, speed: w.speed,
          duration_s: Math.round(seconds(readWav(wav)) * 100) / 100, elapsed_s: Math.round((Date.now() - began) / 100) / 10, created_at: new Date().toISOString(), ...(words ? { words } : {}),
        };
        const dir = once ?? shelf.target;
        names.push(await shelf.save(wav, info, dir).catch((err) => { if (dir === shelf.dir) throw err; notes.add(`${(err as Error).message} L'audio è in ${shelf.dir}.`); return shelf.save(wav, info); }));
        if (dir !== shelf.dir && !this.q.store.config.sounds.seen.includes(dir)) await this.q.store.update((c) => { c.sounds.seen.push(dir); });
        this.version++;
        this.q.changed();
      }
      return [...notes].join(" ") || null;
    } finally { lease.release(); }
  }

  private async words(lease: Lease, w: Wanted, wav: Buffer, rate: number): Promise<Word[]> {
    const { type, body } = form({ model: "words", language: SPEECH[w.model.speech!.family]!.languages[w.language]!, text: spoken(w.text) }, wav);
    const list = JSON.parse((await post(lease, "/v1/audio/alignments", type, body)).toString("utf8")).words;
    if (!Array.isArray(list) || !list.length || !list.every((x) => typeof x?.word === "string" && Number.isFinite(x.start) && Number.isFinite(x.end))) throw new UserError("risposta imprevista dell'allineatore.");
    const ms = (n: number) => Math.round((n / rate) * 1000) / 1000; // measured before the speed was changed
    return list.map((x) => ({ word: x.word, start: ms(x.start), end: ms(x.end) }));
  }
}

/** The recording of a saved voice. */
export const sample = (q: Quarry, id: string): Promise<Buffer> => {
  if (!q.voices.list.some((v) => v.id === id)) throw new UserError("Voce non trovata.", 404);
  return fs.readFile(path.resolve(q.voices.file(id)));
};
