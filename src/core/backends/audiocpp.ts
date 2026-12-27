import type { Backend } from "../types.ts";
import { splitArgs } from "../util.ts";
import { ALIGNER, SPEECH } from "../voices.ts";
import { EXTRA, findBinary, healthStatus } from "./shared.ts";

/** Optional voice component. It reads GGUF files of its own kind, recognised by what they say inside: see quarry.ts. */
export const audiocpp: Backend = {
  id: "audio.cpp", name: "audio.cpp", kind: "speech", locate: "folder", overflowsToDisk: false,
  description: "Componente opzionale per generare voci.",
  homepage: "https://github.com/0xShug0/audio.cpp",
  metrics: [],
  options: [
    { key: "compute", label: "Calcolo", type: "select", default: "vulkan", choices: ["vulkan", "cuda", "metal", "hip", "cpu"], help: "Deve essere compreso nella versione di audio.cpp installata." },
    { key: "device", label: "Scheda video", type: "number", default: 0, min: 0, max: 15 },
    { key: "aligner", label: "Allineatore delle parole", type: "path", default: "", help: "Qwen3 ForcedAligner: dice quando viene pronunciata ogni parola. Vuoto = quello trovato nelle cartelle dei modelli." },
    EXTRA,
  ],
  accepts: () => false,
  detect: (p) => findBinary("audiocpp_server", p, ["", "bin", "build/bin"], "Scarica audio.cpp dal suo sito e indica la cartella.", ["--version"]),
  launch({ binary, model, port, options: o }) {
    const at = (file: string) => ({ path: file, mode: "offline" }), session = SPEECH[model.speech?.family ?? ""]?.session;
    const text = JSON.stringify({
      host: "127.0.0.1", port, backend: o.compute, device: Number(o.device), lazy_load: true, log_request_body: false,
      models: [
        { id: "voice", family: model.speech?.family, task: "tts", ...at(model.path), ...(session ? { session_options: session } : {}) },
        ...(o.aligner ? [{ id: "words", family: ALIGNER, task: "align", ...at(String(o.aligner)) }] : []),
      ],
    }, null, 2);
    return { command: binary, args: ["--no-ui", "--log", ...splitArgs(String(o.extraArgs))], config: { flag: "--config", text } };
  },
  health: healthStatus,
};
