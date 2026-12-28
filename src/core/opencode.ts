import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Model } from "./types.ts";
import { contextOf, UserError } from "./types.ts";
import { writeAtomic } from "./util.ts";
import { t } from "./i18n.ts";

const PROVIDER = "quarry";
export const opencodeDir = () => process.env.QUARRY_OPENCODE_DIR ?? path.join(process.env.XDG_CONFIG_HOME ?? path.join(os.homedir(), ".config"), "opencode");

function entry(m: Model) {
  const context = contextOf(m);
  return {
    name: m.name,
    // Without a limit OpenCode asks for 32000 output tokens, which a small context refuses.
    limit: { context, output: Math.min(32000, Math.floor(context / 4)) },
    capabilities: { tools: true, temperature: true, input: m.vision ? ["text", "image"] : ["text"], output: ["text"] },
  };
}

/** Another program's settings: refused unless they can be written back exactly. */
export async function readJson(file: string, empty: object): Promise<{ text: string; conf: any }> {
  const text = await fs.readFile(file, "utf8").catch((e) => { if (e.code === "ENOENT") return ""; throw e; });
  let conf: any;
  try { conf = text.trim() ? JSON.parse(text) : empty; }
  catch { throw new UserError(t`${file} contains comments or errors: Quarry leaves it alone.`, 409); }
  if (losesDigits(text)) throw new UserError(t`${file} contains numbers too long to be written back unchanged: Quarry leaves it alone.`, 409);
  if (!conf || typeof conf !== "object" || Array.isArray(conf)) throw new UserError(t`${file} is not a JSON object.`, 409);
  if (conf.providers !== undefined && (typeof conf.providers !== "object" || !conf.providers || Array.isArray(conf.providers))) throw new UserError(t`"providers" in ${file} is not valid.`, 409);
  return { text, conf };
}

/** Write only what changed, keeping a copy of the file as it was before the first time. */
export async function writeJson(file: string, text: string, conf: object, next: object): Promise<boolean> {
  if (JSON.stringify(next) === JSON.stringify(conf)) return false;
  if (text && !(await fs.access(`${file}.prima-di-quarry`).then(() => true, () => false))) await fs.writeFile(`${file}.prima-di-quarry`, text, { mode: 0o600 });
  await writeAtomic(file, JSON.stringify(next, null, 2) + "\n");
  return true;
}

async function read(): Promise<{ file: string; text: string; conf: any }> {
  const dir = opencodeDir();
  if (await fs.access(path.join(dir, "opencode.jsonc")).then(() => true, () => false))
    throw new UserError(t`OpenCode uses opencode.jsonc: Quarry leaves it alone, so as not to lose the comments. Add the provider by hand (see docs/opencode.md).`, 409);
  const file = path.join(dir, "opencode.json");
  return { file, ...(await readJson(file, { $schema: "https://opencode.ai/config.json" })) };
}

/** Numbers JavaScript would change by reading and writing them back. */
function losesDigits(text: string): boolean {
  const numbers = text.replace(/"(?:\\.|[^"\\])*"/g, "").match(/-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g) ?? [];
  return numbers.some((t) => (/^-?\d+$/.test(t) ? BigInt(t) !== BigInt(Number(t)) : t.replace(/[eE].*|\D/g, "").replace(/^0+/, "").length > 15));
}

/** The tools of /mcp, under our own name among those of others. */
function withTools(conf: any, port: number | null): any {
  const { [PROVIDER]: had, ...others } = conf.mcp?.servers ?? {};
  if (port === null) return had === undefined ? conf : { ...conf, mcp: { ...conf.mcp, servers: others } };
  if (conf.mcp !== undefined && (!conf.mcp || typeof conf.mcp !== "object" || Array.isArray(conf.mcp))) return conf; // not ours to repair
  // Loading a model and drawing with it can take minutes.
  return { ...conf, mcp: { ...conf.mcp, servers: { ...conf.mcp?.servers, [PROVIDER]: { type: "remote", url: `http://127.0.0.1:${port}/mcp`, oauth: false, timeout: { execution: 1_800_000 } } } } };
}

/** Only the "quarry" entries are written. Everything else in the file is kept as it is. */
export async function syncOpencode(models: Model[], port: number, tools = false): Promise<boolean> {
  const { file, text, conf } = await read();
  const usable = models.filter((m) => m.kind === "text" && !m.problem);
  const next = {
    ...withTools(conf, tools ? port : null),
    providers: {
      ...conf.providers,
      [PROVIDER]: {
        name: "Quarry", package: "@opencode/ai/providers/openai-compatible",
        // Loading a large model can take minutes before the first byte.
        settings: { baseURL: `http://127.0.0.1:${port}/v1`, apiKey: "quarry", headerTimeout: false },
        models: Object.fromEntries(usable.map((m) => [m.id, entry(m)])),
      },
    },
  };
  return writeJson(file, text, conf, next);
}

export async function removeFromOpencode(): Promise<void> {
  const { file, conf } = await read();
  const next = withTools(conf, null);
  if (!next.providers?.[PROVIDER] && next === conf) return;
  delete next.providers?.[PROVIDER];
  await writeAtomic(file, JSON.stringify(next, null, 2) + "\n");
}
