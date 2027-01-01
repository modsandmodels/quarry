import path from "node:path";
import type { Backend } from "../types.ts";
import { num, sleep, splitArgs } from "../util.ts";
import { maskFor, threadsFor } from "../cores.ts";
import { CONTEXT, EXTRA, findBinary, healthStatus, parallel } from "./shared.ts";
import { t } from "../i18n.ts";

/** The main model's progress from one /models/sse line. The small models after it count as the last steps. */
export function loadEvent(line: string): number | null {
  if (!line.startsWith("data:")) return null;
  try {
    const e = JSON.parse(line.slice(5)), p = e.data?.progress;
    // Builds differ: "status_change" in some, "model_status" in others.
    if (!["model_status", "status_change"].includes(e.event) || !p) return null;
    return p.current === p.stages?.[0] ? num(p.value) : 1;
  } catch { return null; }
}

/** Speeds come from the `timings` in each reply, read by the gateway. */
export const llamacpp: Backend = {
  id: "llama.cpp", name: "llama.cpp", kind: "text", locate: "folder", overflowsToDisk: false,
  description: "General engine for GGUF files, on the CPU and almost any graphics card.",
  homepage: "https://github.com/ggml-org/llama.cpp", repo: "ggml-org/llama.cpp", program: "llama-server", like: "llama.cpp",
  build: { target: "llama-server", cuda: ["-DGGML_CUDA=ON"], vulkan: ["-DGGML_VULKAN=ON"] },
  metrics: ["promptTps", "decodeTps", "draftAccepted"],
  options: [
    CONTEXT,
    { key: "kv", label: "KV", type: "select", default: "auto", choices: ["auto", "f16", "q8_0", "q4_0"], basic: true },
    parallel(0, "0 lets llama.cpp decide. Each can use the whole context, but the space is shared: when it runs out, some wait."),
    { key: "gpuLayers", label: "Layers on GPU", type: "text", default: "auto", help: "auto, all or a number." },
    { key: "cpuMoe", label: "MoE layers on CPU", type: "number", default: 0, min: 0, max: 999 },
    { key: "threads", label: "CPU threads", type: "number", default: 0, min: 0, max: 1024, help: "0 lets llama.cpp decide." },
    { key: "mmproj", label: "Vision projector", type: "path", default: "", help: "Empty: uses the one beside the model, if there is one." },
    EXTRA,
  ],
  accepts: (p) => /\.gguf$/i.test(p),
  detect: (p) => findBinary("llama-server", p, ["", "bin", "build/bin"], t`Install llama.cpp, or choose the folder of llama-server.`, ["--version"]),
  launch({ binary, model, port, options: o, cores }) {
    const args = ["--model", model.path, "--alias", model.id, "--host", "127.0.0.1", "--port", String(port), "--gpu-layers", String(o.gpuLayers)];
    if (Number(o.context) > 0) args.push("--ctx-size", String(o.context));
    // Without a shared cache llama.cpp cuts the context in N parts, and clients were told the whole of it.
    if (Number(o.parallel) > 0) args.push("--parallel", String(o.parallel), ...(Number(o.parallel) > 1 ? ["--kv-unified"] : []));
    if (o.kv !== "auto") args.push("--cache-type-k", String(o.kv), "--cache-type-v", String(o.kv));
    if (Number(o.cpuMoe) > 0) args.push("--n-cpu-moe", String(o.cpuMoe));
    if (Number(o.threads) > 0) args.push("--threads", String(o.threads)); else if (cores) args.push("--threads", String(threadsFor(cores)));
    if (cores && process.platform !== "darwin") args.push("--cpu-mask", maskFor(cores));
    if (o.mmproj) args.push("--mmproj", String(o.mmproj));
    return { command: binary, cwd: path.dirname(binary), args: [...args, ...splitArgs(String(o.extraArgs))] };
  },
  health: healthStatus,
  async watchLoad(baseUrl, signal, onProgress) {
    while (!signal.aborted) {
      // Refused until the server is up; older versions answer 404 and simply show no percentage.
      const r = await fetch(`${baseUrl}/models/sse`, { signal }).catch(() => null);
      if (r && !r.ok) return;
      if (r?.body) {
        let rest = "";
        for await (const text of r.body.pipeThrough(new TextDecoderStream())) {
          const lines = (rest + text).split("\n");
          rest = lines.pop()!;
          for (const l of lines) {
            const p = loadEvent(l);
            if (p !== null) onProgress(p);
          }
        }
      }
      await sleep(100);
    }
  },
};
