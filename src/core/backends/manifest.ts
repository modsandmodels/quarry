import { promises as fs } from "node:fs";
import path from "node:path";
import type { Backend, OptionSpec } from "../types.ts";
import { UserError } from "../types.ts";
import { splitArgs } from "../util.ts";
import { CONTEXT, EXTRA, findBinary, healthStatus, tieredHealth, tieredMetrics } from "./shared.ts";

const TYPES = ["number", "text", "select", "switch", "path"];

/** Turn a user's JSON file into a backend, so a new engine needs no new Quarry release. */
export function fromManifest(m: any, file: string): Backend {
  const bad = (why: string): never => { throw new UserError(`${path.basename(file)}: ${why}`); };
  if (!m || typeof m !== "object") bad("atteso un oggetto JSON");
  if (!/^[a-z0-9][a-z0-9.-]{0,40}$/.test(m.id ?? "")) bad("\"id\" mancante o non valido");
  if (typeof m.executable !== "string" || !m.executable) bad("\"executable\" mancante");
  if (!Array.isArray(m.extensions) || !m.extensions.every((e: unknown) => typeof e === "string" && /^\.[\w.]+$/.test(e))) bad("\"extensions\" deve essere un elenco come [\".gguf\"]");
  if (!Array.isArray(m.args) || !m.args.every((a: unknown) => typeof a === "string")) bad("\"args\" deve essere un elenco di testi");
  if (!m.args.some((a: string) => a.includes("{port}"))) bad("\"args\" deve contenere {port}");
  const options: OptionSpec[] = [CONTEXT, ...(m.options ?? []), EXTRA];
  for (const o of options) if (!o?.key || !TYPES.includes(o.type) || o.default === undefined) bad("ogni opzione richiede key, type e default");
  const tiered = m.metrics === "tiered";
  return {
    id: m.id, name: String(m.name ?? m.id), description: String(m.description ?? "Backend aggiunto dall'utente."),
    homepage: /^https:\/\//.test(m.homepage ?? "") ? m.homepage : "", kind: "text", locate: "folder",
    overflowsToDisk: m.overflowsToDisk === true, options,
    metrics: tiered ? ["promptTps", "decodeTps", "expertHit", "expertPcie", "expertSsd", "draftAccepted"] : m.metrics === "timings" ? ["promptTps", "decodeTps", "draftAccepted"] : [],
    accepts: (p) => m.extensions.some((e: string) => p.toLowerCase().endsWith(e.toLowerCase())),
    detect: (p) => findBinary(m.executable, p, ["", "bin", "build/bin"], `Installa ${m.name ?? m.id} e indica la sua cartella.`, m.versionArgs),
    launch({ binary, model, port, options: o }) {
      const vars: Record<string, string> = { model: model.path, id: model.id, port: String(port), ...Object.fromEntries(Object.entries(o).map(([k, v]) => [k, String(v)])) };
      const args = m.args.map((a: string) => a.replace(/\{(\w+)\}/g, (all, k) => vars[k] ?? all));
      return { command: binary, args: [...args, ...splitArgs(String(o.extraArgs))], env: m.env };
    },
    health: typeof m.health === "string"
      ? async (base) => ({ ready: await fetch(base + m.health, { signal: AbortSignal.timeout(1500) }).then((r) => r.status === 200, () => false) })
      : tiered ? tieredHealth : healthStatus,
    readMetrics: tiered ? tieredMetrics : undefined,
  };
}

export async function loadManifests(dir: string): Promise<{ backends: Backend[]; errors: string[] }> {
  const backends: Backend[] = [], errors: string[] = [];
  for (const f of (await fs.readdir(dir).catch(() => [] as string[])).filter((n) => n.endsWith(".json")).sort()) {
    try { backends.push(fromManifest(JSON.parse(await fs.readFile(path.join(dir, f), "utf8")), f)); }
    catch (e) { errors.push(e instanceof UserError ? e.message : `${f}: ${(e as Error).message}`); }
  }
  return { backends, errors };
}
