import type { Backend } from "../types.ts";
import { splitArgs } from "../util.ts";
import { ALIGNER, SPEECH } from "../voices.ts";
import { EXTRA, findBinary, healthStatus } from "./shared.ts";
import { t } from "../i18n.ts";

/** Optional voice component. It reads GGUF files of its own kind, recognised by what they say inside: see quarry.ts. */
export const audiocpp: Backend = {
  id: "audio.cpp", name: "audio.cpp", kind: "speech", locate: "folder", overflowsToDisk: false,
  description: "Reads texts aloud, with voices of your own.",
  homepage: "https://github.com/0xShug0/audio.cpp", repo: "0xShug0/audio.cpp", program: "audiocpp_server", like: "audio.cpp", prefer: ["vulkan"],
  metrics: [],
  options: [
    { key: "compute", label: "Compute", type: "select", default: "auto", choices: ["auto", "vulkan", "cuda", "metal", "hip", "cpu"], help: "The installed version of audio.cpp must include it." },
    { key: "device", label: "Graphics card", type: "number", default: 0, min: 0, max: 15 },
    { key: "aligner", label: "Word aligner", type: "path", default: "", help: "Qwen3 ForcedAligner: tells when each word is said. Empty = the one found in the model folders." },
    { key: "cpuMoe", label: "MoE layers on CPU", type: "number", default: 40, min: 0, max: 40, help: "Only for Drama 3. 40 = all, which takes the least VRAM. Fewer may be quicker on a card with room to spare." },
    EXTRA,
  ],
  accepts: () => false,
  detect: (p) => findBinary("audiocpp_server", p, ["", "bin", "build/bin"], t`Install audio.cpp, or choose its folder.`, ["--version"]),
  launch({ binary, model, port, options: o, accel }) {
    const at = (file: string) => ({ path: file, mode: "offline" }), traits = SPEECH[model.speech?.family ?? ""], session = traits?.moe ? { ...traits.session, [traits.moe]: String(o.cpuMoe) } : traits?.session;
    const text = JSON.stringify({
      host: "127.0.0.1", port, backend: o.compute !== "auto" ? o.compute : accel === "rocm" ? "hip" : accel === "cuda" || accel === "metal" || accel === "cpu" ? accel : process.platform === "darwin" ? "metal" : "vulkan", device: Number(o.device), lazy_load: true, log_request_body: false,
      models: [
        { id: "voice", family: model.speech?.family, task: "tts", ...at(model.path), ...(session ? { session_options: session } : {}) },
        ...(o.aligner ? [{ id: "words", family: ALIGNER, task: "align", ...at(String(o.aligner)) }] : []),
      ],
    }, null, 2);
    return { command: binary, args: ["--no-ui", "--log", ...splitArgs(String(o.extraArgs))], config: { flag: "--config", text } };
  },
  health: healthStatus,
};
