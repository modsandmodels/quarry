import type { Backend } from "../types.ts";
import { splitArgs } from "../util.ts";
import { CONTEXT, EXTRA, findBinary, parallel, tieredHealth, tieredMetrics } from "./shared.ts";

export const basalt: Backend = {
  id: "basalt", name: "Basalt", kind: "text", locate: "folder", overflowsToDisk: true,
  description: "Modelli MoE su GPU NVIDIA Blackwell, con gli expert divisi tra VRAM, RAM e SSD.",
  homepage: "https://github.com/jesdga95/basalt",
  metrics: ["promptTps", "decodeTps", "expertHit", "expertPcie", "expertSsd", "draftAccepted"],
  options: [
    CONTEXT,
    { key: "gpu", label: "GPU", type: "text", default: "0" },
    { key: "kv", label: "KV", type: "select", default: "auto", choices: ["auto", "int8", "fp8", "nvfp4"], basic: true },
    parallel(1, "Le altre aspettano. Ognuna può usare tutto il contesto, ma lo spazio di norma è in comune: se finisce, qualcuna aspetta. Più richieste lasciano meno VRAM agli expert."),
    { key: "pleIo", label: "Tabelle PLE", type: "select", default: "auto", choices: ["auto", "ram", "direct"], help: "Solo per i modelli che le hanno." },
    { key: "vision", label: "Visione", type: "select", default: "off", choices: ["off", "dynamic", "cpu"] },
    { key: "spec", label: "Token speculativi", type: "number", default: -1, min: -1, max: 64, help: "-1 lascia decidere a Basalt, 0 disattiva." },
    { key: "suffixDraft", label: "Suffix draft", type: "number", default: 0, min: 0, max: 64 },
    { key: "vramReserveMiB", label: "VRAM da lasciare libera (MiB)", type: "number", default: 512, min: 0, max: 65536 },
    { key: "ramReserveMiB", label: "RAM da lasciare libera (MiB)", type: "number", default: 0, min: 0, max: 524288, help: "0 usa il valore di Basalt." },
    EXTRA,
  ],
  single: /^(glm5-?next|ernie55)$/,
  accepts: (p) => /\.basalt$/i.test(p),
  detect: (p) => findBinary("basalt", p, ["", "bin"], "Installa Basalt e indica la sua cartella.", ["--version"]),
  launch({ binary, model, port, options: o }) {
    const args = ["serve", model.path, "--alias", model.id, "--port", String(port), "--gpu", String(o.gpu), "--vram-reserve-mib", String(o.vramReserveMiB)];
    if (Number(o.context) > 0) args.push("--max-context", String(o.context));
    if (Number(o.parallel) > 1) args.push("--max-running", String(o.parallel));
    if (o.kv !== "auto") args.push("--kv", String(o.kv));
    if (o.pleIo !== "auto") args.push("--ple-io", String(o.pleIo));
    if (o.vision !== "off") args.push("--vision", String(o.vision));
    if (Number(o.spec) >= 0) args.push("--spec", String(o.spec));
    if (Number(o.suffixDraft) > 0) args.push("--suffix-draft", String(o.suffixDraft));
    if (Number(o.ramReserveMiB) > 0) args.push("--ram-reserve-mib", String(o.ramReserveMiB));
    return { command: binary, args: [...args, ...splitArgs(String(o.extraArgs))] };
  },
  health: tieredHealth,
  readMetrics: tieredMetrics,
};
