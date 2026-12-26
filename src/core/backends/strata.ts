import path from "node:path";
import type { Backend } from "../types.ts";
import { isWindows, splitArgs } from "../util.ts";
import { EXTRA, exists, parallel, tieredHealth, tieredMetrics } from "./shared.ts";

const PYTHON = isWindows ? "terminal/.venv/Scripts/python.exe" : "terminal/.venv/bin/python";
const SERVER = "terminal/serve/server.py";

/** Strata's own setup writes one strata-<model>.json per model; that file is the model Quarry loads. */
export const strata: Backend = {
  id: "strata", name: "Strata", kind: "text", locate: "folder", overflowsToDisk: true,
  description: "Modelli MoE su GPU NVIDIA, AMD e Intel. I modelli si preparano con il setup di Strata.",
  homepage: "https://github.com/Niko1221/Strata",
  metrics: ["promptTps", "decodeTps", "expertHit", "expertPcie", "expertSsd", "draftAccepted"],
  options: [parallel(0, "0 usa il valore nel file del modello. Ognuna ha il proprio contesto intero, che occupa altra VRAM. Strata può concederne meno: lo scrive nel log."), EXTRA],
  single: /^strata-(ling32|nemochonk)/i,
  accepts: (p) => /^strata-.+\.json$/i.test(path.basename(p)),
  async detect(root) {
    if (!root) return { installed: false, hint: "Installa Strata dal sorgente e indica la sua cartella." };
    for (const f of [SERVER, PYTHON])
      if (!(await exists(path.join(root, f)))) return { installed: false, hint: `Manca ${f} in ${root}. Esegui prima il setup di Strata.` };
    return { installed: true, path: root };
  },
  launch: ({ binary: root, model, port, options }) => ({
    command: path.join(root, PYTHON), cwd: root,
    args: [path.join(root, SERVER), "--engine", "strata", "--config", model.path, "--port", String(port), ...(Number(options.parallel) > 0 ? ["--parallel", String(options.parallel)] : []), ...splitArgs(String(options.extraArgs))],
  }),
  health: tieredHealth,
  readMetrics: tieredMetrics,
};
