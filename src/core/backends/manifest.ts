import { promises as fs } from "node:fs";
import path from "node:path";
import type { Backend, OptionSpec } from "../types.ts";
import { UserError } from "../types.ts";
import { splitArgs } from "../util.ts";
import { REPO } from "../github.ts";
import { audiocpp } from "./audiocpp.ts";
import { basalt } from "./basalt.ts";
import { llamacpp } from "./llamacpp.ts";
import { sdcpp } from "./sdcpp.ts";
import { CONTEXT, EXTRA, findBinary, healthStatus, tieredHealth, tieredMetrics } from "./shared.ts";
import { t } from "../i18n.ts";

const TYPES = ["number", "text", "select", "switch", "path"];
const text = (v: unknown): v is string => typeof v === "string", texts = (v: unknown): v is string[] => Array.isArray(v) && v.every(text);

/** An option as the rest of Quarry expects it: what is wrong here would break the page or the start much later. */
function sound(o: any): o is OptionSpec {
  if (!o || typeof o !== "object" || !text(o.key) || !/^[A-Za-z][\w.-]{0,40}$/.test(o.key) || !TYPES.includes(o.type)) return false;
  if (![o.label, o.help].every((v) => v === undefined || text(v)) || ![o.min, o.max].every((v) => v === undefined || Number.isFinite(v))) return false;
  if (o.type === "select") return texts(o.choices) && o.choices.includes(o.default);
  return o.type === "number" ? Number.isFinite(o.default) : o.type === "switch" ? typeof o.default === "boolean" : text(o.default);
}

/** Turn a user's JSON file into a backend, so a new engine needs no new Quarry release. */
export function fromManifest(m: any, file: string): Backend {
  const bad = (why: string): never => { throw new UserError(`${path.basename(file)}: ${why}`); };
  if (!m || typeof m !== "object") bad(t`a JSON object is expected`);
  if (!/^[a-z0-9][a-z0-9.-]{0,40}$/.test(m.id ?? "")) bad(t`"id" is missing or not valid`);
  if (m.repo !== undefined && (typeof m.repo !== "string" || !REPO.test(m.repo))) bad(t`"repo" must look like "owner/name"`);
  const line = (v: unknown, most: number) => (text(v) ? v.replace(/\s+/g, " ").trim().slice(0, most) : "");
  const from = { id: m.id as string, name: line(m.name, 80) || m.id as string, description: line(m.description, 300) || "Added by you.", added: true, ...(m.repo ? { repo: m.repo as string } : {}) };
  /** One that comes from a repository only counts in its own folder: found by name elsewhere, it would be another program. */
  const own = (detect: Backend["detect"]): Backend["detect"] => (m.repo ? async (p) => (p ? detect(p) : { installed: false, hint: t`Install ${from.name}, or choose its folder.` }) : detect);
  if (m.like !== undefined) {
    // A copy of a known engine: the same in everything but its name and where it comes from.
    const base = [llamacpp, basalt, sdcpp, audiocpp].find((b) => b.id === m.like);
    if (!base) bad(t`"like" must be the id of a known engine`);
    const { repo: _, ...rest } = base!;
    return { ...rest, ...from, detect: own(base!.detect), homepage: m.repo ? `https://github.com/${m.repo}` : base!.homepage };
  }
  if (typeof m.executable !== "string" || !m.executable) bad(t`"executable" is missing`);
  if (m.repo && /[\\/]/.test(m.executable)) bad(t`"executable" must be a name, not a path`);
  if (!Array.isArray(m.extensions) || !m.extensions.every((e: unknown) => typeof e === "string" && /^\.[\w.]+$/.test(e))) bad(t`"extensions" must be a list such as [".gguf"]`);
  if (!Array.isArray(m.args) || !m.args.every((a: unknown) => typeof a === "string")) bad(t`"args" must be a list of texts`);
  if (!m.args.some((a: string) => a.includes("{port}"))) bad(t`"args" must contain {port}`);
  if (m.options !== undefined && (!Array.isArray(m.options) || !m.options.every(sound))) bad(t`every option needs key, type and default`);
  if ((m.versionArgs !== undefined && !texts(m.versionArgs)) || (m.health !== undefined && !(text(m.health) && m.health.startsWith("/"))) || (m.env !== undefined && !(m.env && typeof m.env === "object" && texts(Object.values(m.env))))) bad(t`"versionArgs", "health" or "env" is not valid`);
  const options: OptionSpec[] = [CONTEXT, ...(m.options ?? []).map((o: OptionSpec) => ({ ...o, label: o.label ?? o.key })), EXTRA];
  const tiered = m.metrics === "tiered";
  return {
    ...from, program: m.executable,
    homepage: /^https:\/\//.test(m.homepage ?? "") ? m.homepage : m.repo ? `https://github.com/${m.repo}` : "", kind: "text", locate: "folder",
    overflowsToDisk: m.overflowsToDisk === true, options,
    metrics: tiered ? ["promptTps", "decodeTps", "expertHit", "expertPcie", "expertSsd", "draftAccepted"] : m.metrics === "timings" ? ["promptTps", "decodeTps", "draftAccepted"] : [],
    accepts: (p) => m.extensions.some((e: string) => p.toLowerCase().endsWith(e.toLowerCase())),
    detect: own((p) => findBinary(m.executable, p, ["", "bin", "build/bin"], t`Install ${from.name}, or choose its folder.`, m.versionArgs)),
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
    try { backends.push({ ...fromManifest(JSON.parse(await fs.readFile(path.join(dir, f), "utf8")), f), file: path.join(dir, f) }); }
    catch (e) { errors.push(e instanceof UserError ? e.message : `${f}: ${(e as Error).message}`); }
  }
  return { backends, errors };
}
