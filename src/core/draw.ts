import { randomInt } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { DrawClock, type DrawProfile, type DrawProgress, expected, isDrawProfile, totalMs } from "./draw-clock.ts";
import type { Lease } from "./engine.ts";
import type { Source } from "./gallery.ts";
import type { Quarry } from "./quarry.ts";
import { edited, framed } from "./prompt.ts";
import { shrink } from "./shrink.ts";
import { editSize, sides, sizeProblem } from "./sizes.ts";
import { type Model, type Options, UserError } from "./types.ts";
import { sleep, writeAtomic } from "./util.ts";
import { t } from "./i18n.ts";

export interface Drawing extends DrawProgress { id: number; model: string; prompt: string; /** The picture being edited. */ from: string | null; cancelling: boolean }
export interface DrawResult { id: number; names: string[]; error: string | null; /** Something the user should know about a picture that did come out. */ note: string | null }
/** What a picture would take. `exact`: that very size was measured before. null: nothing to base it on yet. */
export interface Estimate { etaMs: number | null; exact: boolean; cold: boolean; size: string }

/** The active LoRA, checked to be inside its folder. */
export function loraFile(o: Options): { file: string; name: string } | null {
  if (!o.lora) return null;
  const dir = path.resolve(String(o.loraDir)), file = path.resolve(dir, String(o.lora));
  if (!o.loraDir || !file.startsWith(dir + path.sep)) throw new UserError(t`The active LoRA must be a file inside the LoRA folder. Check the model's options.`);
  return { file, name: path.relative(dir, file).split(path.sep).join("/") };
}

/** The engine reads the picture to be edited at 1024 pixels at least on its short side, and 2048 at most. */
const LEAST = 1024, MOST = 2048;

/** The pixels that set the pace. An edit also reads the picture it starts from. */
function workload(width: number, height: number, from?: Source): number {
  if (!from) return width * height;
  const short = Math.min(from.width, from.height), k = (from.fast ? LEAST : Math.min(MOST, Math.max(LEAST, short))) / short;
  return width * height + Math.round(from.width * from.height * k * k);
}

async function reference(from: Source): Promise<Buffer> {
  const png = await fs.readFile(from.file);
  return from.fast ? shrink(png, LEAST).catch(() => { throw new UserError(t`The image is damaged.`); }) : png;
}

/** Makes one picture at a time and keeps it, whether or not a window is open. */
export class Studio {
  current: Drawing | null = null;
  last: DrawResult | null = null;
  /** Goes up when the folder's contents change, so that clients know to read it again. */
  version = 0;
  private readonly q: Quarry;
  private readonly file: string;
  private profiles: Record<string, unknown> | null = null;
  private abort: AbortController | null = null;
  private count = 0;
  /** The engine that has already made a picture: the first one also reads the weights. */
  private warm = "";
  private work: Promise<void> = Promise.resolve();

  constructor(q: Quarry, home: string) { this.q = q; this.file = path.join(home, "drawings.json"); }

  /** Before starting: size, steps, what this computer did last time, and whether the engine must start first. */
  async estimate(modelId: unknown, asked: unknown, from?: Source): Promise<Estimate> {
    const model = this.q.models.find((m) => m.id === modelId);
    if (!model) throw new UserError(t`Model not found.`, 404);
    if (model.kind !== "image") throw new UserError(t`${model.name} does not make images.`);
    if (from && !model.sizes?.edit) throw new UserError(t`${model.name} does not edit images.`);
    const size = from ? editSize(from.width, from.height, model.sizes!.step, model.sizes!.edit!) : asked, why = sizeProblem(size, model.sizes?.step);
    if (why) throw new UserError(why);
    const pixels = workload(...sides(size as string), from), cold = this.cold(model), p = await this.past(model, pixels, cold, !!from);
    return { etaMs: p ? Math.round(totalMs(p, Number(model.options.steps)) + (cold ? this.q.loadMs(model) : 0)) : null, exact: p !== undefined && isDrawProfile(this.profiles![this.key(model, pixels, cold, !!from)]), cold, size: size as string };
  }

  /** `dir`: a folder for this picture only, already checked. `from`: the picture to change as the prompt says. */
  start(body: any, dir?: string, from?: Source): number {
    if (this.current) throw new UserError(t`An image is already being made.`, 409);
    const model = this.q.models.find((m) => m.id === body.model);
    if (!model) throw new UserError(t`Model not found.`, 404);
    if (model.kind !== "image") throw new UserError(t`${model.name} does not make images.`);
    const prompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
    if (!prompt) throw new UserError(t`Write a description.`);
    // The engine would silently round up, and the picture would not be the size written beside it.
    if (from && !model.sizes?.edit) throw new UserError(t`${model.name} does not edit images.`);
    const size = body.size ?? (from ? editSize(from.width, from.height, model.sizes!.step, model.sizes!.edit!) : "1024x1024"), why = sizeProblem(size, model.sizes?.step);
    if (why) throw new UserError(why);
    const [width, height] = sides(size);
    const lora = loraFile(model.options), steps = Number(model.options.steps), cfg = Number(model.sizes?.cfg ?? model.options.cfg), seed = Number.isInteger(body.seed) && body.seed >= 0 ? body.seed : randomInt(2 ** 31);
    const id = ++this.count, abort = this.abort = new AbortController();
    this.last = null;
    const request = {
      prompt, negative_prompt: String(body.negative_prompt ?? ""), width, height, seed, batch_count: 1, output_format: "png",
      sample_params: { sample_steps: steps, guidance: { txt_cfg: cfg } }, lora: lora ? [{ path: lora.name, multiplier: 1 }] : [],
    };
    this.current = { id, model: model.id, prompt, from: from?.name ?? null, cancelling: false, phase: "loading", step: null, steps, progress: null, elapsedMs: 0, etaMs: null };
    this.work = this.run(id, model, request, abort, dir, from).then(({ names, note }) => { this.last = { id, names, error: null, note }; }, (e) => { this.last = { id, names: [], error: abort.signal.aborted ? null : (e as Error).message, note: null }; })
      .finally(() => { this.current = null; this.abort = null; this.q.changed(); });
    this.q.changed();
    return id;
  }

  /** Stop at the engine's next step. */
  cancel(): void {
    if (!this.current || !this.abort) return;
    this.current = { ...this.current, cancelling: true };
    this.abort.abort();
    const e = this.q.engine.state;
    // Still loading, for this picture only: nobody needs that engine any more.
    if (e.status === "loading" && e.model === this.current.model && e.waiting === 0) void this.q.engine.unload().catch(() => {});
    this.q.changed();
  }

  async close(): Promise<void> { this.abort?.abort(); await this.work; }
  /** Settled once the picture under way is made, or is not going to be. */
  settled(): Promise<void> { return this.work; }

  private key = (m: Model, pixels: number, cold: boolean, edit: boolean) => [m.id, m.sizeBytes, Number(m.sizes?.cfg ?? m.options.cfg) > 1 ? "cfg" : "", ...(edit ? ["edit"] : []), cold ? "cold" : "", pixels].join("|");

  private gpu = () => this.q.system.gpus.map((g) => g.name).join("+");
  private cold(m: Model): boolean { const e = this.q.engine; return !(e.state.status === "ready" && e.state.model === m.id && this.warm === `${e.pid}`); }

  private async past(m: Model, pixels: number, cold: boolean, edit: boolean): Promise<DrawProfile | undefined> {
    this.profiles ??= await fs.readFile(this.file, "utf8").then(JSON.parse).then((v) => (v && typeof v === "object" && !Array.isArray(v) ? v : {}), () => ({}));
    const here = (v: unknown): v is DrawProfile => isDrawProfile(v) && (!v.gpu || !this.gpu() || v.gpu === this.gpu()); // another card, another pace
    const like = (c: boolean) => { const prefix = this.key(m, 0, c, edit).slice(0, -1); return Object.entries(this.profiles!).filter(([k]) => k.startsWith(prefix)).map(([, v]) => v).filter(here); };
    const exact = this.profiles![this.key(m, pixels, cold, edit)];
    if (here(exact)) return exact;
    // A warm engine starts sooner than a cold one but draws at the same pace: until it has its own record, that one will do.
    const cooled = like(true), warm = cold ? [] : like(false), start = expected(warm.length ? warm : cooled, pixels);
    return start && { ...expected([...cooled, ...like(false)], pixels)!, prepMs: start.prepMs };
  }

  private async run(id: number, model: Model, request: any, abort: AbortController, once?: string, from?: Source): Promise<{ names: string[]; note: string | null }> {
    const pixels = workload(request.width, request.height, from), began = Date.now(), e = this.q.engine;
    const cold = this.cold(model);
    const clock = new DrawClock(began, request.sample_params.sample_steps, pixels, await this.past(model, pixels, cold, !!from));
    const publish = () => {
      if (this.current?.id !== id) return;
      // Before the engine says otherwise a load takes no measurable time: image engines read the weights later.
      this.current = { ...this.current, ...clock.snapshot(Date.now(), e.state.load?.etaMs ?? 0) };
      this.q.changed();
    };
    publish();
    const tick = setInterval(publish, 1000);
    let lease: Lease | null = null;
    try {
      const sent = from ? { prompt: edited(request.prompt, model.sizes), ref_images: [(await reference(from)).toString("base64")] } : { prompt: framed(request.prompt, model.sizes) };
      lease = await e.acquire(model.id, abort.signal);
      clock.begin(Date.now());
      publish();
      const images = await this.job(lease, { ...request, ...sent }, abort.signal, (stage, done, total) => { clock.stage(Date.now(), stage, done, total); publish(); });
      const now = Date.now(), profile = clock.finish(now), names: string[] = [];
      const g = this.q.gallery, dir = once ?? g.target;
      let note: string | null = null;
      for (const b of images) {
        const png = Buffer.from(b, "base64"), info = {
        prompt: request.prompt, ...(request.negative_prompt ? { negative_prompt: request.negative_prompt } : {}), model: model.id, model_name: model.name, width: request.width, height: request.height,
        steps: request.sample_params.sample_steps, cfg: request.sample_params.guidance.txt_cfg, seed: request.seed, elapsed_s: Math.round((now - began) / 100) / 10, created_at: new Date(now).toISOString(), ...(from ? { edited_from: from.name, original: from.original, ...(from.fast ? { fast: true } : {}) } : {}),
        };
        // Minutes of work must not be lost because a disk was unplugged meanwhile.
        names.push(await g.save(png, info, dir).catch((err) => { if (dir === g.dir) throw err; note = t`${(err as Error).message} The image is in ${g.dir}.`; return g.save(png, info); }));
      }
      if (!note && dir !== g.dir && !this.q.store.config.pictures.seen.includes(dir)) await this.q.store.update((c) => { c.pictures.seen.push(dir); });
      this.version++;
      this.warm = `${e.pid}`;
      if (profile) { this.profiles![this.key(model, pixels, cold, !!from)] = { ...profile, ...(this.gpu() ? { gpu: this.gpu() } : {}) }; void writeAtomic(this.file, JSON.stringify(this.profiles)).catch(() => {}); }
      return { names, note };
    } finally { clearInterval(tick); lease?.release(); }
  }

  /** Follow one job of stable-diffusion.cpp's own API, which reports its stages. */
  private async job(lease: Lease, request: object, signal: AbortSignal, onStage: (stage: string, done: number | null, total: number | null) => void): Promise<string[]> {
    const call = async (method: string, p: string, body?: object): Promise<any> => {
      const r = await fetch(lease.baseUrl + p, { method, headers: { "content-type": "application/json" }, body: body && JSON.stringify(body), signal: AbortSignal.any([lease.signal, AbortSignal.timeout(15_000)]) });
      const j: any = await r.json().catch(() => ({}));
      if (r.status === 404 && method === "POST") throw new UserError(t`This version of stable-diffusion.cpp is too old: update it.`, 502);
      if (!r.ok) throw new UserError(String(j.message ?? j.error?.message ?? j.error ?? t`The engine answered with error ${r.status}`), 502);
      return j;
    };
    const died = (e: unknown) => { throw lease.signal.aborted ? new UserError(t`${lease.backend.name} stopped while generating. See the log in Activity.`, 502) : e; };
    const { id } = await call("POST", "/sdcpp/v1/img_gen", request).catch(died);
    let seen = "", asked = false, failures = 0;
    for (;;) {
      if (signal.aborted && !asked) { asked = true; await call("POST", `/sdcpp/v1/jobs/${id}/cancel`, {}).catch(() => {}); }
      const j = await call("GET", `/sdcpp/v1/jobs/${id}`).catch((e) => { if (lease.signal.aborted || ++failures > 5) died(e); return null; });
      if (j) {
        failures = 0;
        if (j.status === "completed" && !asked) return (j.result?.images ?? []).map((i: any) => i.b64_json);
        if (["completed", "failed", "cancelled"].includes(j.status)) throw new UserError(asked ? t`Generation cancelled.` : String(j.error?.message ?? t`The engine did not make the image.`), 502);
        const p = j.progress ?? {}, now = `${p.stage}|${p.completed}`;
        if (now !== seen) { seen = now; onStage(String(p.stage), p.completed ?? null, p.total ?? null); }
      }
      await sleep(100);
    }
  }
}
