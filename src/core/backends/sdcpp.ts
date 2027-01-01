import type { Backend } from "../types.ts";
import { splitArgs } from "../util.ts";
import { threadsFor } from "../cores.ts";
import { EXTRA, findBinary } from "./shared.ts";
import { t } from "../i18n.ts";

/** Optional image component. Never matched by a folder scan: image models are several files the user picks. */
export const sdcpp: Backend = {
  id: "stable-diffusion.cpp", name: "stable-diffusion.cpp", kind: "image", locate: "folder", overflowsToDisk: false,
  description: "Makes and edits images.",
  homepage: "https://github.com/leejet/stable-diffusion.cpp", repo: "leejet/stable-diffusion.cpp", program: "sd-server", like: "stable-diffusion.cpp",
  build: { target: "sd-server", cuda: ["-DSD_CUDA=ON"], vulkan: ["-DSD_VULKAN=ON"] },
  metrics: [],
  options: [
    { key: "llm", label: "Text encoder", type: "path", default: "" },
    { key: "llmVision", label: "Text encoder projector", type: "path", default: "" },
    { key: "vae", label: "VAE", type: "path", default: "" },
    { key: "loraDir", label: "LoRA folder", type: "path", default: "" },
    { key: "lora", label: "Active LoRA", type: "text", default: "", help: "Name of the file in the LoRA folder." },
    { key: "steps", label: "Steps", type: "number", default: 20, min: 1, max: 150, basic: true },
    { key: "cfg", label: "CFG", type: "number", default: 5, min: 0, max: 30, basic: true },
    { key: "offload", label: "Keep the weights in RAM", type: "switch", default: true },
    EXTRA,
  ],
  accepts: () => false,
  detect: (p) => findBinary("sd-server", p, ["", "bin", "build/bin"], t`Install stable-diffusion.cpp, or choose the folder of sd-server.`),
  launch({ binary, model, port, options: o, cores }) {
    const args = ["--listen-ip", "127.0.0.1", "--listen-port", String(port), "--diffusion-model", model.path];
    if (o.llm) args.push("--llm", String(o.llm));
    if (o.llmVision) args.push("--llm_vision", String(o.llmVision));
    if (o.vae) args.push("--vae", String(o.vae));
    if (o.loraDir) args.push("--lora-model-dir", String(o.loraDir));
    if (o.offload) args.push("--offload-to-cpu");
    if (cores) args.push("--threads", String(threadsFor(cores)));
    args.push("--diffusion-fa", "--vae-tiling");
    return { command: binary, args: [...args, ...splitArgs(String(o.extraArgs))] };
  },
  health: async (base) => ({ ready: await fetch(`${base}/v1/models`, { signal: AbortSignal.timeout(1500) }).then((r) => r.ok, () => false) }),
};
