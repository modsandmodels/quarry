import path from "node:path";
import type { Backend } from "../types.ts";
import { splitArgs } from "../util.ts";
import { CONTEXT, EXTRA, findBinary, healthStatus } from "./shared.ts";

/** Speeds come from the `timings` in each reply, read by the gateway. */
export const llamacpp: Backend = {
  id: "llama.cpp", name: "llama.cpp", kind: "text", locate: "folder", overflowsToDisk: false,
  description: "Motore generico per i file GGUF, su CPU e su quasi tutte le GPU.",
  homepage: "https://github.com/ggml-org/llama.cpp",
  metrics: ["promptTps", "decodeTps", "draftAccepted"],
  options: [
    CONTEXT,
    { key: "gpuLayers", label: "Layer su GPU", type: "text", default: "auto", help: "auto, all oppure un numero." },
    { key: "cpuMoe", label: "Layer MoE su CPU", type: "number", default: 0, min: 0, max: 999 },
    { key: "threads", label: "Thread CPU", type: "number", default: 0, min: 0, max: 1024, help: "0 lascia decidere a llama.cpp." },
    { key: "mmproj", label: "Proiettore visione", type: "path", default: "", help: "Vuoto: usa quello accanto al modello, se c'è." },
    EXTRA,
  ],
  accepts: (p) => /\.gguf$/i.test(p),
  detect: (p) => findBinary("llama-server", p, ["", "bin", "build/bin"], "Installa llama.cpp e indica la cartella di llama-server.", ["--version"]),
  launch({ binary, model, port, options: o }) {
    const args = ["--model", model.path, "--alias", model.id, "--host", "127.0.0.1", "--port", String(port), "--gpu-layers", String(o.gpuLayers)];
    if (Number(o.context) > 0) args.push("--ctx-size", String(o.context));
    if (Number(o.cpuMoe) > 0) args.push("--n-cpu-moe", String(o.cpuMoe));
    if (Number(o.threads) > 0) args.push("--threads", String(o.threads));
    if (o.mmproj) args.push("--mmproj", String(o.mmproj));
    return { command: binary, cwd: path.dirname(binary), args: [...args, ...splitArgs(String(o.extraArgs))] };
  },
  health: healthStatus,
};
