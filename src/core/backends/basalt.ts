import type { Backend } from "../types.ts";
import path from "node:path";
import { isWindows, splitArgs } from "../util.ts";
import { CONTEXT, EXTRA, findBinary, parallel, tieredHealth, tieredMetrics } from "./shared.ts";
import { t } from "../i18n.ts";

/** The --kv values each architecture takes, from Basalt's own guide (docs/models/index.md, 0.12). */
const KV: Record<string, string[]> = {
  qwen4exp: ["fp16", "int8", "nvfp4", "k8v4", "k8v5"], deepseek41: ["fp8", "fp16"], qwen35: ["fp16", "int8", "nvfp4", "k8v5"], qwen35moe: ["fp16", "int8", "nvfp4", "k8v5"],
  hy4flash: ["fp16", "fp8", "int8", "nvfp4", "f32"], inkling2: ["fp16", "fp8", "int8", "nvfp4"], ernie55: ["fp8", "fp16"], gemma4: ["fp16", "fp8", "nvfp4"], glm5next: [],
  mistral5: ["fp8", "int8"], museglimmer: ["fp16", "int8", "fp8", "nvfp4"],
};

export const basalt: Backend = {
  id: "basalt", name: "Basalt", kind: "text", locate: "folder", overflowsToDisk: true,
  description: "MoE models on NVIDIA Blackwell cards, with the experts split between VRAM, RAM and SSD.",
  homepage: "https://github.com/jesdga95/basalt", repo: "jesdga95/basalt", program: "basalt", like: "basalt", needs: { uv: true, cublas: true },
  metrics: ["promptTps", "decodeTps", "expertHit", "expertPcie", "expertSsd", "draftAccepted"],
  options: [
    CONTEXT,
    { key: "gpu", label: "GPU", type: "text", default: "0" },
    { key: "kv", label: "KV", type: "select", default: "auto", choices: ["auto", "fp16", "int8", "fp8", "nvfp4", "k8v4", "k8v5", "f32"], basic: true, official: KV },
    parallel(1, "The others wait. Each can use the whole context, but the space is normally shared: when it runs out, some wait. More requests leave less VRAM for the experts."),
    { key: "pleIo", label: "PLE tables", type: "select", default: "auto", choices: ["auto", "ram", "direct"], help: "Only for models that have them." },
    { key: "vision", label: "Vision", type: "select", default: "off", choices: ["off", "dynamic", "cpu"] },
    { key: "spec", label: "Speculative tokens", type: "number", default: -1, min: -1, max: 64, help: "-1 lets Basalt decide, 0 turns it off." },
    { key: "suffixDraft", label: "Suffix draft", type: "number", default: 0, min: 0, max: 64 },
    { key: "vramReserveMiB", label: "VRAM to leave free (MiB)", type: "number", default: 512, min: 0, max: 65536 },
    { key: "ramReserveMiB", label: "RAM to leave free (MiB)", type: "number", default: 0, min: 0, max: 524288, help: "0 uses Basalt's own value." },
    EXTRA,
  ],
  single: /^(glm5-?next|ernie55)$/,
  accepts: (p) => /\.basalt$/i.test(p),
  detect: (p) => findBinary("basalt", p, ["", "bin"], t`Install Basalt, or choose its folder.`, ["--version"]),
  launch({ binary, model, port, options: o, cores, libraries }) {
    const args = ["serve", model.path, "--alias", model.id, "--port", String(port), "--gpu", String(o.gpu), "--vram-reserve-mib", String(o.vramReserveMiB)];
    if (Number(o.context) > 0) args.push("--max-context", String(o.context));
    if (Number(o.parallel) > 1) args.push("--max-running", String(o.parallel));
    if (o.kv !== "auto") args.push("--kv", String(o.kv));
    if (o.pleIo !== "auto") args.push("--ple-io", String(o.pleIo));
    if (o.vision !== "off") args.push("--vision", String(o.vision));
    if (Number(o.spec) >= 0) args.push("--spec", String(o.spec));
    if (Number(o.suffixDraft) > 0) args.push("--suffix-draft", String(o.suffixDraft));
    if (Number(o.ramReserveMiB) > 0) args.push("--ram-reserve-mib", String(o.ramReserveMiB));
    const extra = splitArgs(String(o.extraArgs)), place = isWindows ? "PATH" : "LD_LIBRARY_PATH";
    if (cores && !extra.some((a) => /^--pool-(affinity|workers)\b/.test(a))) args.push("--pool-affinity", cores.choice === "performance" ? "p-cores" : "all");
    return { command: binary, args: [...args, ...extra], ...(libraries ? { env: { [place]: [libraries, process.env[place]].filter(Boolean).join(path.delimiter) } } : {}) };
  },
  health: tieredHealth,
  readMetrics: tieredMetrics,
};
