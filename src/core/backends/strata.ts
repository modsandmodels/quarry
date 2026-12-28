import path from "node:path";
import type { Backend } from "../types.ts";
import { isWindows, splitArgs } from "../util.ts";
import { EXTRA, exists, parallel, tieredHealth, tieredMetrics } from "./shared.ts";
import { t } from "../i18n.ts";

const PYTHON = isWindows ? "terminal/.venv/Scripts/python.exe" : "terminal/.venv/bin/python";
const SERVER = "terminal/serve/server.py";

/** Strata's own setup writes one strata-<model>.json per model; that file is the model Quarry loads. */
export const strata: Backend = {
  id: "strata", name: "Strata", kind: "text", locate: "folder", overflowsToDisk: true,
  description: "MoE models on NVIDIA, AMD and Intel cards. Strata's own setup prepares the models.",
  homepage: "https://github.com/Niko1221/Strata",
  metrics: ["promptTps", "decodeTps", "expertHit", "expertPcie", "expertSsd", "draftAccepted"],
  options: [parallel(0, "0 uses the value in the model's file. Each has a whole context of its own, which takes more VRAM. Strata may allow fewer: it says so in the log."), EXTRA],
  single: /^strata-(ling32|nemochonk)/i,
  accepts: (p) => /^strata-.+\.json$/i.test(path.basename(p)),
  async detect(root) {
    if (!root) return { installed: false, hint: t`Install Strata from source, then choose its folder.` };
    for (const f of [SERVER, PYTHON])
      if (!(await exists(path.join(root, f)))) return { installed: false, hint: t`${f} is missing in ${root}. Run Strata's setup first.` };
    return { installed: true, path: root };
  },
  launch: ({ binary: root, model, port, options }) => ({
    command: path.join(root, PYTHON), cwd: root,
    args: [path.join(root, SERVER), "--engine", "strata", "--config", model.path, "--port", String(port), ...(Number(options.parallel) > 0 ? ["--parallel", String(options.parallel)] : []), ...splitArgs(String(options.extraArgs))],
  }),
  health: tieredHealth,
  readMetrics: tieredMetrics,
};
