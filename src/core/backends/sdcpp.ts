import type { Backend } from "../types.ts";
import { splitArgs } from "../util.ts";
import { EXTRA, findBinary } from "./shared.ts";

/** Optional image component. Never matched by a folder scan: image models are several files the user picks. */
export const sdcpp: Backend = {
  id: "stable-diffusion.cpp", name: "stable-diffusion.cpp", kind: "image", locate: "folder", overflowsToDisk: false,
  description: "Componente opzionale per generare immagini.",
  homepage: "https://github.com/leejet/stable-diffusion.cpp",
  metrics: [],
  options: [
    { key: "llm", label: "Text encoder", type: "path", default: "" },
    { key: "llmVision", label: "Proiettore del text encoder", type: "path", default: "" },
    { key: "vae", label: "VAE", type: "path", default: "" },
    { key: "loraDir", label: "Cartella LoRA", type: "path", default: "" },
    { key: "lora", label: "LoRA attiva", type: "text", default: "", help: "Nome del file nella cartella LoRA." },
    { key: "steps", label: "Passi", type: "number", default: 20, min: 1, max: 150, basic: true },
    { key: "cfg", label: "CFG", type: "number", default: 5, min: 0, max: 30, basic: true },
    { key: "offload", label: "Tieni i pesi in RAM", type: "switch", default: true },
    EXTRA,
  ],
  accepts: () => false,
  detect: (p) => findBinary("sd-server", p, ["", "bin", "build/bin"], "Compila stable-diffusion.cpp con sd-server e indica la cartella."),
  launch({ binary, model, port, options: o }) {
    const args = ["--listen-ip", "127.0.0.1", "--listen-port", String(port), "--diffusion-model", model.path];
    if (o.llm) args.push("--llm", String(o.llm));
    if (o.llmVision) args.push("--llm_vision", String(o.llmVision));
    if (o.vae) args.push("--vae", String(o.vae));
    if (o.loraDir) args.push("--lora-model-dir", String(o.loraDir));
    if (o.offload) args.push("--offload-to-cpu");
    args.push("--diffusion-fa", "--vae-tiling");
    return { command: binary, args: [...args, ...splitArgs(String(o.extraArgs))] };
  },
  health: async (base) => ({ ready: await fetch(`${base}/v1/models`, { signal: AbortSignal.timeout(1500) }).then((r) => r.ok, () => false) }),
};
