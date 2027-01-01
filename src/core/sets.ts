import type { Kind, OptionValue } from "./types.ts";

/** A model made of several files, with the settings its makers give for it. */
export interface ModelSet {
  id: SetId; kind: Exclude<Kind, "text">; name: string; about: string; engine: string; folder: string;
  /** The first without a role is the model; a role is the option that holds the path of another file. */
  files: { repo: string; path: string; bytes: number; role?: string }[];
  options: Record<string, OptionValue>;
  /** `free`: no conditions on use, commercial use included. */
  license: { name: string; url: string; free: boolean };
}
export type SetId = "z-image-turbo" | "ming-3-tts" | "drama-3";

const ALIGNER = { repo: "audio-cpp/audio.cpp-gguf", path: "Qwen3-ForcedAligner-0.6B-GGUF/qwen3-forced-aligner-0.6b-q8_0.gguf", bytes: 1_142_622_368, role: "aligner" };

/** Ready to download from the Images and Voice pages. Any other model can still be added from its files. */
export const SETS: readonly ModelSet[] = [
  {
    id: "z-image-turbo", kind: "image", name: "Z-Image Turbo", about: "Quick and light: good pictures in eight steps.", engine: "stable-diffusion.cpp", folder: "Z-Image-Turbo",
    files: [
      { repo: "leejet/Z-Image-Turbo-GGUF", path: "z_image_turbo-Q8_0.gguf", bytes: 6_580_000_000 },
      { repo: "unsloth/Qwen3-4B-Instruct-2507-GGUF", path: "Qwen3-4B-Instruct-2507-Q4_K_M.gguf", bytes: 2_500_000_000, role: "llm" },
      { repo: "Comfy-Org/z_image_turbo", path: "split_files/vae/ae.safetensors", bytes: 335_000_000, role: "vae" },
    ],
    options: { steps: 8, cfg: 1 }, license: { name: "Apache 2.0", url: "https://huggingface.co/Tongyi-MAI/Z-Image-Turbo", free: true },
  },
  {
    id: "ming-3-tts", kind: "speech", name: "Ming 3.0 TTS", about: "Small: it runs on almost any computer. It speaks seven languages, not Italian.", engine: "audio.cpp", folder: "Ming-3.0-TTS",
    files: [{ repo: "audio-cpp/Ming-3.0-TTS-0.5B-GGUF", path: "ming-3.0-tts-0.5b-bf16.gguf", bytes: 2_998_284_288 }, ALIGNER],
    options: {}, license: { name: "MIT", url: "https://huggingface.co/inclusionAI/Ming-3.0-tts-0.5B", free: true },
  },
  {
    id: "drama-3", kind: "speech", name: "Drama 3", about: "The best voices, and it acts out directions. It speaks nine languages and needs a lot of memory.", engine: "audio.cpp", folder: "Drama-3",
    files: [{ repo: "Jmica/Drama-3-GGUF", path: "drama-3-backbone-8bit-experts-Q4_K_S.gguf", bytes: 24_603_394_560 }, ALIGNER],
    options: {}, license: { name: "Fish Audio Community License", url: "https://huggingface.co/fishaudio/drama-3/blob/main/LICENSE", free: false },
  },
];
