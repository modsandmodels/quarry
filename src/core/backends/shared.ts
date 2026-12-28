import { promises as fs } from "node:fs";
import path from "node:path";
import type { Detection, Health, Metrics, OptionSpec } from "../types.ts";
import { getJson, isExecutable, isWindows, num, run, which } from "../util.ts";
import { t } from "../i18n.ts";

export const exe = (name: string) => (isWindows ? `${name}.exe` : name);

export const CONTEXT: OptionSpec = { key: "context", label: "Context", type: "number", default: 0, min: 0, max: 4_194_304, basic: true };
/** Requests answered together. `none` is the value that adds no argument, so the engine starts as it always did. */
export const parallel = (none: 0 | 1, help: string): OptionSpec =>
  ({ key: "parallel", label: "Requests at once", type: "number", default: none, min: none, max: 64, basic: true, help });
export const EXTRA: OptionSpec = { key: "extraArgs", label: "Extra arguments", type: "text", default: "", help: "Added to the engine's command line." };

/** Find an executable: the configured path (file or folder), then PATH. */
export async function findBinary(name: string, configured: string | undefined, subdirs: string[], hint: string, versionArgs?: string[]): Promise<Detection> {
  let found: string | undefined;
  if (configured) {
    // A file chosen directly must be this engine: it is about to be run.
    const direct = path.basename(configured).toLowerCase() === exe(name).toLowerCase() ? [configured] : [];
    for (const c of [...direct, ...subdirs.map((d) => path.join(configured, d, exe(name)))])
      if (await isExecutable(c)) { found = c; break; }
    if (!found) return { installed: false, hint: t`${exe(name)} was not found in ${configured}.` };
  } else found = await which(name);
  if (!found) return { installed: false, hint };
  const out = versionArgs ? await run(found, versionArgs) : null;
  const version = /version:?\s*([^\s(]+(?:\s*\(build \d+[^)]*\))?)/i.exec(out ?? "")?.[1] ?? /v?\d+\.\d+[^\s]*/.exec(out ?? "")?.[0];
  return { installed: true, path: found, version };
}

export async function healthStatus(baseUrl: string): Promise<Health> {
  const r = await fetch(`${baseUrl}/health`, { signal: AbortSignal.timeout(1500) }).catch(() => null);
  if (!r) return { ready: false };
  const j: any = await r.json().catch(() => ({}));
  const percent = num(j.percent);
  return { ready: r.ok && j.loaded !== false && !j.loading, progress: percent === null ? undefined : percent / 100 };
}

/** Basalt and Strata: /v1/status also says how many GiB are in place. */
export async function tieredHealth(baseUrl: string): Promise<Health> {
  const h = await healthStatus(baseUrl);
  if (h.ready || h.progress === undefined) return h;
  const load = await getJson(`${baseUrl}/v1/status`).then((s) => s.load, () => null);
  return { ...h, loadedGiB: num(load?.gib) ?? undefined };
}

const ratio = (a: number | null, b: number | null) => (a === null || !b ? null : a / b);

/** Basalt and Strata share the JSON /metrics document. */
export async function tieredMetrics(baseUrl: string): Promise<Partial<Metrics>> {
  const j = await getJson(`${baseUrl}/metrics`);
  const live = j.live
    ? { busy: j.live.state !== "idle", phase: typeof j.live.phase === "string" ? j.live.phase : null, decodeTps: num(j.live.tok_s) }
    : null;
  const requests: any[] = Array.isArray(j.requests) ? j.requests : [];
  const r = requests.reduce((a, b) => ((num(b?.time) ?? 0) > (num(a?.time) ?? 0) ? b : a), requests[0]);
  if (!r) return { live };
  const prompt = num(r.prompt_tokens), cached = num(r.reused), ms = num(r.prompt_ms);
  const fresh = prompt === null ? null : prompt - (cached ?? 0);
  return {
    live,
    at: num(r.time) === null ? null : r.time * 1000,
    promptTokens: prompt, cachedTokens: cached, outputTokens: num(r.output_tokens),
    // A fully cached prompt was not read again, so it has no speed.
    promptTps: fresh && ms ? fresh / (ms / 1000) : null,
    decodeTps: num(r.decode_tok_s),
    expertHit: num(r.hit_rate), expertPcie: num(r.pcie_share), expertSsd: num(r.ssd_share),
    draftAccepted: ratio(num(r.drafts_accepted), num(r.drafts_offered)),
  };
}

/** The `timings` object llama.cpp style servers put in their replies. */
export function timingsToMetrics(t: any): Partial<Metrics> {
  const prompt = num(t.prompt_n), cached = num(t.cache_n);
  return {
    at: Date.now(),
    promptTokens: prompt === null ? null : prompt + (cached ?? 0), cachedTokens: cached, outputTokens: num(t.predicted_n),
    promptTps: prompt ? num(t.prompt_per_second) : null, decodeTps: num(t.predicted_per_second),
    draftAccepted: ratio(num(t.draft_n_accepted), num(t.draft_n)),
  };
}

export const exists = (p: string) => fs.access(p).then(() => true, () => false);
