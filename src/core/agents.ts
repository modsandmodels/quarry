import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { isMap, isSeq, parseDocument, stringify, type Document, type YAMLMap } from "yaml";
import { guideText } from "./guide.ts";
import { opencodeDir, readJson, removeFromOpencode, syncOpencode, writeJson } from "./opencode.ts";
import type { Backend, Model } from "./types.ts";
import { contextOf, UserError } from "./types.ts";
import { which, writeAtomic } from "./util.ts";

export const AGENTS = ["opencode", "dsh", "pi", "vibe"] as const;
export type AgentId = (typeof AGENTS)[number];
/** `except`: models kept out. New ones are in until somebody says otherwise. */
export interface AgentSetting { on: boolean; except: string[] }

const home = () => process.env.QUARRY_AGENTS_HOME ?? os.homedir();
const dshDir = () => process.env.DSH_HOME ?? path.join(home(), ".dsh");
const vibeDir = () => process.env.VIBE_HOME ?? path.join(home(), ".vibe");
const piDir = () => process.env.PI_CODING_AGENT_DIR ?? path.join(home(), ".pi", "agent");
const exists = (p: string) => fs.access(p).then(() => true, () => false);
const output = (m: Model) => Math.min(32000, Math.floor(contextOf(m) / 4));
const input = (m: Model) => (m.vision ? ["text", "image"] : ["text"]);
const url = (port: number) => `http://127.0.0.1:${port}/v1`;

export interface Agent { id: AgentId; name: string; found(): Promise<boolean>; sync(models: Model[], port: number): Promise<unknown>; remove(): Promise<unknown> }

/** Each dsh profile has its own list of changes, which people edit too: only our provider is touched and comments stay. */
async function dshProfiles(): Promise<string[]> {
  const root = path.join(dshDir(), "profiles"), names = await fs.readdir(root).catch(() => [] as string[]), out: string[] = [];
  for (const n of names) if (await exists(path.join(root, n, "cordis.yml")) || await exists(path.join(root, n, "cordis.patch.yml"))) out.push(path.join(root, n, "cordis.patch.yml"));
  return out;
}

/** The same change made on the text itself, so that not a space of what others wrote moves. Null when the shape does not allow it. */
function patchText(text: string, doc: Document, provider: object | null): string | null {
  const list = doc.contents as any, lineStart = (n: number) => text.lastIndexOf("\n", n - 1) + 1, lineEnd = (n: number) => { const e = text.indexOf("\n", n - 1); return e < 0 ? text.length : e + 1; };
  const block = (v: unknown, column: number) => stringify(v, { lineWidth: 0 }).replace(/^(?=.)/gm, " ".repeat(column));
  const append = (at: number, more: string) => text.slice(0, at) + (at && text[at - 1] !== "\n" ? "\n" : "") + more + text.slice(at);
  if (list === null) return provider && append(text.length, block([{ id: "llm-pi-ai", config: { providers: { quarry: provider } } }], 0));
  if (!list.items.length && list.range) return provider && text.slice(0, list.range[0]) + block([{ id: "llm-pi-ai", config: { providers: { quarry: provider } } }], 0).trimEnd() + text.slice(list.range[1]);
  if (list.flow) return null;
  const entry = list.items.findLast((i: unknown) => isMap(i) && i.get("id") === "llm-pi-ai") as YAMLMap | undefined;
  if (!entry) return provider && append(text.length, block([{ id: "llm-pi-ai", config: { providers: { quarry: provider } } }], list.range[0] - lineStart(list.range[0])));
  const providers = entry.getIn(["config", "providers"]);
  if (!isMap(providers) || providers.flow || !providers.items.length) return null;
  const pair = providers.items.find((p: any) => p.key?.value === "quarry") as any, first = (providers.items[0] as any).key.range[0];
  let from = lineStart(first), to = from;
  if (pair) { if (!pair.value?.range) return null; from = lineStart(pair.key.range[0]); to = lineEnd(pair.value.range[1]); }
  if (!provider && providers.items.length === 1) {
    if (entry.items.length !== 2 || (entry.get("config") as YAMLMap).items.length !== 1 || list.items.length === 1) return null;
    from = lineStart(entry.range![0]); // the entry was ours alone
  }
  return text.slice(0, from) + (provider ? block({ quarry: provider }, first - lineStart(first)) : "") + text.slice(to);
}

export function editDsh(text: string, provider: object | null, file = "cordis.patch.yml"): string {
  const doc: Document = parseDocument(text, { keepSourceTokens: true });
  if (doc.errors.length || (doc.contents !== null && !isSeq(doc.contents))) throw new UserError(`${file} non è leggibile: Quarry non lo modifica.`, 409);
  const before = JSON.stringify(doc.toJS()), patched = patchText(text, doc, provider);
  if (doc.contents === null) { if (!provider) return text; doc.contents = doc.createNode([]) as any; }
  const list = doc.contents as any, at = list.items.findLastIndex((i: unknown) => isMap(i) && i.get("id") === "llm-pi-ai");
  if (at < 0) { if (!provider) return text; list.add(doc.createNode({ id: "llm-pi-ai", config: { providers: { quarry: provider } } })); }
  else {
    const entry = list.items[at] as YAMLMap, providers = entry.getIn(["config", "providers"]);
    if (provider) {
      for (const p of [["config"], ["config", "providers"]]) { const v = entry.getIn(p); if (v === undefined || v === null) entry.setIn(p, doc.createNode({})); else if (!isMap(v)) throw new UserError(`${file} ha una forma imprevista: Quarry non lo modifica.`, 409); }
      entry.setIn(["config", "providers", "quarry"], doc.createNode(provider));
    } else {
      if (!isMap(providers) || !providers.has("quarry")) return text;
      providers.delete("quarry");
      if (!providers.items.length && entry.items.length === 2 && (entry.get("config") as YAMLMap).items.length === 1) list.delete(at); // the entry was ours alone
    }
  }
  if (JSON.stringify(doc.toJS()) === before) return text;
  // Trust the edited text only if it reads exactly as intended, whatever the order of the providers.
  const same = (a: any, b: any): boolean => a === b || (a && b && typeof a === "object" && typeof b === "object" && Array.isArray(a) === Array.isArray(b) && Object.keys(a).length === Object.keys(b).length && Object.keys(a).every((k) => same(a[k], b[k])));
  if (patched !== null) { const check = parseDocument(patched); if (!check.errors.length && same(check.toJS(), doc.toJS())) return patched; }
  return doc.toString({ lineWidth: 0, flowCollectionPadding: true });
}

async function dsh(provider: object | null): Promise<void> {
  for (const file of await dshProfiles()) {
    const text = await fs.readFile(file, "utf8").catch((e) => { if (e.code === "ENOENT") return ""; throw e; }), next = editDsh(text, provider, file);
    if (next === text) continue;
    if (text && !(await exists(`${file}.prima-di-quarry`))) await fs.writeFile(`${file}.prima-di-quarry`, text, { mode: 0o600 });
    await writeAtomic(file, next);
  }
}

const piFile = () => path.join(piDir(), "models.json");
async function pi(provider: object | null): Promise<void> {
  const file = piFile(), { text, conf } = await readJson(file, { $schema: "https://pi.dev/schemas/models.schema.json" });
  if (!provider && !conf.providers?.quarry) return;
  const { quarry: _, ...others } = conf.providers ?? {};
  await writeJson(file, text, conf, { ...conf, providers: provider ? { ...conf.providers, quarry: provider } : others });
}

/** Vibe reads every file in config.d, below the user's own config.toml, and never writes there: ours needs no merging. */
const vibeFile = () => path.join(vibeDir(), "config.d", "quarry.toml");
export function vibeText(models: Model[], port: number): string {
  const s = JSON.stringify, alias = (m: Model) => s(`quarry/${m.id}`); // a JSON string is a TOML string too
  return `# Written by Quarry: edits are lost. What you choose in config.toml wins over this file.
active_model = ${alias(models[0]!)}

[[providers]]
name = "quarry"
api_base = ${s(url(port))}
api_key_env_var = ""
${models.map((m) => `
[[models]]
name = ${s(m.id)}
provider = "quarry"
alias = ${alias(m)}
display_name = ${s(m.name)}
max_context_length = ${contextOf(m)}
supports_images = ${Boolean(m.vision)}
${m.backend === "basalt" ? 'thinking = "high"\n' : ""}`).join("")}`;
}
async function vibe(text: string | null): Promise<void> {
  const file = vibeFile(), old = await fs.readFile(file, "utf8").catch((e) => { if (e.code === "ENOENT") return null; throw e; });
  if (old !== null && !old.startsWith("# Written by Quarry")) throw new UserError(`${file} non è di Quarry: non lo modifico.`, 409);
  if (text === null) { if (old !== null) { await fs.rm(file); await fs.rmdir(path.dirname(file)).catch(() => {}); } }
  else if (text !== old) await writeAtomic(file, text);
}

export const agents: Agent[] = [
  { id: "opencode", name: "OpenCode", found: async () => (await exists(opencodeDir())) || Boolean(await which("opencode")), sync: syncOpencode, remove: removeFromOpencode },
  {
    id: "dsh", name: "DeepSeek Harness", found: async () => (await dshProfiles()).length > 0, remove: () => dsh(null),
    sync: (models, port) => dsh(models.length ? {
      displayName: "Quarry", api: "openai-completions", baseURL: url(port),
      // dsh wants a credential for every provider. Quarry has none, and a header keeps out of its credential store.
      headers: { Authorization: "Bearer quarry" },
      // Loading a large model can take minutes before the first word.
      timeoutMs: 1_800_000, streamIdleTimeoutMs: 1_800_000,
      models: models.map((m) => ({ id: m.id, name: m.name, contextWindow: contextOf(m), maxTokens: output(m), input: input(m) })),
    } : null),
  },
  {
    id: "pi", name: "pi", found: async () => (await exists(piDir())) || Boolean(await which("pi")), remove: () => pi(null),
    sync: (models, port) => pi(models.length ? {
      name: "Quarry", baseUrl: url(port), api: "openai-completions", apiKey: "quarry",
      models: models.map((m) => ({ id: m.id, name: m.name, contextWindow: contextOf(m), maxTokens: output(m), input: input(m) })),
    } : null),
  },
  {
    id: "vibe", name: "Mistral Vibe", remove: () => vibe(null),
    // uv puts programs in ~/.local/bin, which a desktop session may not have on its PATH.
    found: async () => (await exists(vibeDir())) || Boolean(await which("vibe")) || exists(path.join(home(), ".local", "bin", process.platform === "win32" ? "vibe.exe" : "vibe")),
    sync: (models, port) => vibe(models.length ? vibeText([...models].sort((a, b) => Number(/mistral|nemochonk|devstral/i.test(b.name)) - Number(/mistral|nemochonk|devstral/i.test(a.name))), port) : null),
  },
];

const MARK = "<!-- Written by Quarry";
/** Where Claude Code looks, and the shared place read by Codex, OpenCode, dsh, pi and Vibe. */
async function guideFiles(): Promise<string[]> {
  const at = (d: string) => path.join(home(), d, "skills", "quarry", "SKILL.md");
  return [at(".agents"), ...(await exists(path.join(home(), ".claude")) ? [at(".claude")] : [])];
}
const mine = async (f: string) => { const t = await fs.readFile(f, "utf8").catch(() => null); return { text: t, ours: t === null || t.includes(MARK) }; };

export async function writeGuide(backends: Backend[], port: number): Promise<void> {
  const next = guideText(backends, port);
  for (const f of await guideFiles()) {
    const { text, ours } = await mine(f);
    if (!ours) throw new UserError(`${f} non è di Quarry: non lo sovrascrivo.`, 409);
    if (text !== next) await writeAtomic(f, next);
  }
}
export async function removeGuide(): Promise<void> {
  for (const f of await guideFiles()) { const { text, ours } = await mine(f); if (text !== null && ours) { await fs.rm(f); await fs.rmdir(path.dirname(f)).catch(() => {}); } }
}
