import { t } from "./i18n.ts";
/** Picture sizes: what each model is made for, and what the user wants to see. Shared with the window. */

/** Sides are multiples of 32, which every engine takes as they are; the engine's own limit is 4096 a side. */
const CATALOG = [
  "1024x1024", "1344x768", "768x1344", "1152x896", "896x1152",
  "1536x1536", "1920x1088", "1088x1920", "1664x1248", "1248x1664",
  "2048x2048", "2560x1440", "1440x2560",
  "2880x2880", "3840x2176", "2176x3840", "3328x2496", "2496x3328",
  "4096x4096",
];
const MP = 1 << 20;
export const MAX_SIDE = 4096;

export const sides = (size: string): [number, number] => { const [w, h] = size.split("x").map(Number); return [w!, h!]; };
export const pixels = (size: string): number => { const [w, h] = sides(size); return w * h; };

const between = (min: number, max: number, side = MAX_SIDE) => CATALOG.filter((s) => pixels(s) >= min * MP && pixels(s) <= max * MP && Math.max(...sides(s)) <= side);

/** For models nobody told Quarry about: common sizes, not a claim about the model. */
export const COMMON = between(0, 4);

interface Family { name: string; step: number; sizes: string[]; source: string; /** The only CFG a distilled model works with. */ cfg?: number; /** It wants English, and misses the point of short descriptions: see prompt.ts. */ framed?: boolean; /** It also changes a picture given to it, well from this many megapixels up. */ edit?: number }
/**
 * Only families whose makers say in writing which sizes they are made for. Where versions that share one structure
 * differ, the sizes good for all of them. `step` is what the engine rounds sides up to.
 */
export const FAMILIES: Record<string, Family> = {
  // "about 4 MP to 20 MP"; the wider 16 MP sizes on the card go past the engine's side limit.
  "minimax-h3-image": { name: "MiniMax-H3-Image", step: 32, sizes: between(3.5, 20), source: "https://huggingface.co/MiniMaxAI/MiniMax-H3-Image", cfg: 1, framed: true, edit: 4 },
  "qwen-image-2.1": { name: "Qwen-Image-2.1", step: 32, sizes: ["2048x2048", "2752x1536", "1536x2752", "2400x1792", "1792x2400", "2528x1696", "1696x2528"], source: "https://huggingface.co/Qwen/Qwen-Image-2.1" },
  // The card's 1140 is brought to the multiple of 16 below it.
  "qwen-image": { name: "Qwen-Image", step: 16, sizes: ["1328x1328", "1664x928", "928x1664", "1472x1136", "1136x1472", "1584x1056", "1056x1584"], source: "https://huggingface.co/Qwen/Qwen-Image" },
  "z-image": { name: "Z-Image", step: 16, sizes: between(0.25, 4), source: "https://huggingface.co/Tongyi-MAI/Z-Image" },
  "ideogram-4": { name: "Ideogram 4", step: 16, sizes: between(0, 4, 2048), source: "https://github.com/ideogram-oss/ideogram4" },
  "ideogram-4.6": { name: "Ideogram 4.6", step: 16, sizes: between(0, 16), source: "https://github.com/leejet/stable-diffusion.cpp/blob/master/docs/models/ideogram4.md" },
  // Turbo goes to 2K, Raw only to 1K, and the file does not say which it is.
  "krea-2": { name: "Krea 2", step: 16, sizes: between(0.9, 1.1), source: "https://github.com/krea-ai/krea-2" },
  "ernie-image": { name: "ERNIE-Image", step: 16, sizes: ["1024x1024", "1376x768", "768x1376", "1200x896", "896x1200", "1264x848", "848x1264"], source: "https://huggingface.co/baidu/ERNIE-Image" },
  "flux-3": { name: "FLUX.3", step: 16, sizes: between(0.9, 8), source: "https://docs.bfl.ml/flux_3/flux3_image_klein" },
  "flux-2": { name: "FLUX.2", step: 16, sizes: between(0.9, 4), source: "https://docs.bfl.ai/flux_2/flux2_overview" },
  "flux-1": { name: "FLUX.1", step: 16, sizes: between(0.1, 2), source: "https://bfl.ai/announcements/24-08-01-bfl" },
  "sd-3": { name: "Stable Diffusion 3", step: 16, sizes: between(0.9, 1.1), source: "https://stability.ai/news/introducing-stable-diffusion-3-5" },
  sdxl: { name: "Stable Diffusion XL", step: 64, sizes: between(0.9, 1.1), source: "https://huggingface.co/docs/diffusers/api/pipelines/stable_diffusion/stable_diffusion_xl" },
};

/** The weights that tell families apart: the engine looks at the same ones. */
const MARKS = new Set([
  "video_patch_proj.weight", "condition_proj.weight", "audio_patch_proj.weight", "txt_in.text_norm.weight", "transformer_blocks.0.img_mod.1.weight", "time_text_embed.addition_t_embedding.weight",
  "img_in.weight", "txt_in.weight", "cap_embedder.0.weight", "x_pad_token", "local_decoder.out_conv.weight", "sigvq_embedder.1.weight", "reference_latent_indicator.weight", "ref_latent_proj.weight",
  "embed_image_indicator.weight", "txtfusion.projector.weight", "text_fusion.projector.weight", "layers.0.adaLN_sa_ln.weight", "emb_in.image.weight", "txt_mode_blocks.0.q_proj.weight", "single_blocks.0.qkv.weight",
  "single_transformer_blocks.0.qkv.weight", "double_stream_modulation_img.lin.weight", "double_blocks.0.img_attn.qkv.weight", "double_blocks.0.img_mlp.gate_proj.weight", "distilled_guidance_layer.in_proj.weight",
  "joint_blocks.0.x_block.attn.qkv.weight", "label_emb.0.0.weight", "input_blocks.0.0.weight", "middle_block.1.norm.weight",
]);

/** Fed one weight at a time, with its dimensions from the innermost out, as GGUF lists them. */
export class FamilyReader {
  private readonly seen = new Map<string, number[]>();
  see(name: string, dims: number[]): void {
    const n = name.replace(/^(model\.diffusion_model|diffusion_model|transformer|unet)\./, "");
    if (MARKS.has(n)) this.seen.set(n, dims);
  }
  /** The family, or undefined: a guess would be worse than none. */
  family(file: string): string | undefined {
    const has = (...n: string[]) => n.every((x) => this.seen.has(x)), dim = (n: string, i: number) => this.seen.get(n)?.[i];
    if (has("emb_in.image.weight") && (has("txt_mode_blocks.0.q_proj.weight") || has("single_blocks.0.qkv.weight") || has("single_transformer_blocks.0.qkv.weight"))) return "flux-3";
    if (has("reference_latent_indicator.weight", "ref_latent_proj.weight")) return "ideogram-4.6";
    if (has("embed_image_indicator.weight")) return "ideogram-4";
    if (has("txtfusion.projector.weight") || has("text_fusion.projector.weight")) return "krea-2";
    if (has("joint_blocks.0.x_block.attn.qkv.weight")) return "sd-3";
    if (has("txt_in.text_norm.weight")) return "qwen-image-2.1";
    if (has("transformer_blocks.0.img_mod.1.weight")) return has("time_text_embed.addition_t_embedding.weight") || dim("img_in.weight", 0) !== 64 ? undefined : "qwen-image";
    if (has("cap_embedder.0.weight")) return has("x_pad_token") && !has("local_decoder.out_conv.weight") && !has("sigvq_embedder.1.weight") ? "z-image" : undefined;
    if (has("layers.0.adaLN_sa_ln.weight")) return "ernie-image";
    if (has("video_patch_proj.weight", "condition_proj.weight")) return has("audio_patch_proj.weight") ? undefined : "minimax-h3-image";
    if (has("double_stream_modulation_img.lin.weight")) return "flux-2";
    // Relatives of FLUX.1 differ in what goes in; only the plain one has these widths.
    if (has("double_blocks.0.img_attn.qkv.weight")) return !has("distilled_guidance_layer.in_proj.weight") && !has("double_blocks.0.img_mlp.gate_proj.weight") && dim("img_in.weight", 0) === 64 && dim("txt_in.weight", 0) === 4096 ? "flux-1" : undefined;
    // SDXL Turbo is made for 512x512 and looks the same inside: only its name gives it away.
    if (has("label_emb.0.0.weight", "middle_block.1.norm.weight") && dim("input_blocks.0.0.weight", 2) === 4) return /turbo/i.test(file) ? undefined : "sdxl";
    return undefined;
  }
}

/** What the user changed for one model. Only the differences are kept, so better defaults still reach everything else. */
export interface SizeChoice { added: string[]; hidden: string[] }
export interface ModelSizes extends SizeChoice {
  /** The model Quarry recognised, or null. */
  known: string | null;
  /** Where its sizes come from: a page by its makers, the file itself, or null for the common ones. */
  source: string | null;
  step: number;
  /** The only CFG this model works with, used whatever the options say; null when it can be chosen. */
  cfg: number | null;
  framed: boolean;
  /** The megapixels an edit needs to come out well; null when the model cannot edit. */
  edit: number | null;
  native: string[];
  shown: string[];
  /** The size last picked for this model, shown or not; null before the first time. */
  last: string | null;
}

const order = (a: string, b: string) => CLASSES.indexOf(classOf(a)) - CLASSES.indexOf(classOf(b)) || Math.abs(Math.log(sides(a)[0] / sides(a)[1])) - Math.abs(Math.log(sides(b)[0] / sides(b)[1])) || sides(b)[0] - sides(a)[0];

export function sizesOf(info: { family?: string; resolution?: string }, choice?: SizeChoice, last?: string): ModelSizes {
  const f = info.family ? FAMILIES[info.family] : undefined, declared = !f && info.resolution ? info.resolution : null;
  const near = (s: string) => pixels(s) / pixels(declared!) > 0.85 && pixels(s) / pixels(declared!) < 1.15;
  const native = f?.sizes ?? (declared ? [...new Set([declared, ...CATALOG.filter(near)])] : COMMON);
  const added = choice?.added ?? [], hidden = choice?.hidden ?? [];
  return { known: f?.name ?? null, source: f?.source ?? (declared ? "file" : null), step: f?.step ?? 16, cfg: f?.cfg ?? null, framed: f?.framed ?? false, edit: f?.edit ?? null, native, added, hidden, shown: [...new Set([...native, ...added])].filter((s) => !hidden.includes(s)).sort(order), last: last !== undefined && !sizeProblem(last, f?.step) ? last : null };
}

/**
 * The size an edit comes out: the picture's own, or larger with the same shape when the model needs it. MiniMax-H3-Image
 * at 1 MP leaves changes to the whole picture (night, a style) half done and too harsh; at 4 MP they come out right.
 */
export function editSize(width: number, height: number, step: number, megapixels = 1): string {
  const area = width * height, k = Math.min(Math.sqrt(Math.max(area, megapixels * MP) / area), MAX_SIDE / Math.max(width, height));
  return [width, height].map((v) => Math.min(Math.floor(MAX_SIDE / step) * step, Math.max(Math.ceil(64 / step) * step, Math.round((v * k) / step) * step))).join("x");
}

/** Why a size cannot be used, in words for the user; null when it can. */
export function sizeProblem(size: unknown, step = 16): string | null {
  const m = typeof size === "string" ? /^([1-9]\d{1,3})x([1-9]\d{1,3})$/.exec(size) : null, both = m ? [Number(m[1]), Number(m[2])] : [];
  if (!m || both.some((v) => v < 64 || v > MAX_SIDE)) return t`Both sides must be between 64 and ${MAX_SIDE}, in multiples of ${step}.`;
  if (both.every((v) => v % step === 0)) return null;
  const fit = both.map((v) => Math.min(MAX_SIDE, Math.max(Math.ceil(64 / step) * step, Math.round(v / step) * step)));
  return t`Both sides must be multiples of ${step}. The closest is ${fit.join(" × ")}.`;
}

const CLASSES = [t`Under 1 MP`, t`Fast, 1 MP`, t`High quality, 2 MP`, t`Sharpest, 4 MP`, t`Very large, 8 MP`, t`Huge, 16 MP`];
const classOf = (s: string) => { const m = pixels(s) / MP; return CLASSES[m < 0.75 ? 0 : m < 1.5 ? 1 : m < 3 ? 2 : m < 6 ? 3 : m < 12 ? 4 : 5]!; };
/** Sizes by area, smallest first. */
export const grouped = (list: string[]): [group: string, sizes: string[]][] => CLASSES.map((c): [string, string[]] => [c, list.filter((s) => classOf(s) === c).sort(order)]).filter(([, l]) => l.length);

/** In order of preference: 1152x896 lies between two names and is always called 4:3. */
const RATIOS = ["1:1", "4:3", "3:2", "16:9", "2:1", "21:9", "3:4", "2:3", "9:16", "1:2", "9:21", "5:4", "4:5"];
/** The usual name of a shape, when it has one. */
export function ratio(size: string): string {
  const [w, h] = sides(size);
  return RATIOS.find((r) => { const [a, b] = r.split(":").map(Number); return Math.abs(Math.log((w / h) / (a! / b!))) < 0.04; }) ?? "";
}

/** Every size worth listing for a model, shown or not. */
export const listed = (s: ModelSizes): string[] => [...new Set([...COMMON, ...s.native, ...s.added])];
