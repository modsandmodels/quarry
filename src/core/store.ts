import { promises as fs } from "node:fs";
import path from "node:path";
import { AGENTS, type AgentId, type AgentSetting } from "./agents.ts";
import { type SizeChoice, sizeProblem } from "./sizes.ts";
import type { Installed } from "./engines.ts";
import { CORE_CHOICES, type CoreChoice } from "./cores.ts";
import type { Options } from "./types.ts";
import { UserError } from "./types.ts";
import { writeAtomic } from "./util.ts";
import { type LanguageChoice, LANGUAGES, setLanguage, t } from "./i18n.ts";

export interface SavedModel { id: string; path: string; name?: string; backend?: string; options?: Options; hidden?: boolean; added?: boolean; sizes?: SizeChoice; /** The size last picked for it. */ size?: string }
export interface Folders { dir: string | null; seen: string[] }
export interface Config {
  port: number;
  /** Of the window and of the messages; "auto" follows the system. */
  language: LanguageChoice;
  /** Folders scanned for models. */
  modelDirs: string[];
  /** Where each backend is installed. */
  backends: Record<string, { path?: string; installed?: Installed }>;
  /** Look for new versions of Quarry and of the engines it installed, once a day. */
  updates: boolean;
  /** Models added by hand, and changes to scanned ones. */
  models: SavedModel[];
  /** Unload after this many idle minutes; 0 keeps the model loaded. */
  idleMinutes: number;
  /** Coding agents whose model list Quarry keeps up to date. */
  agents: Record<AgentId, AgentSetting>;
  /** Keep the guide for coding agents installed. Not shown in the window. */
  agentGuide: boolean;
  /** Where new pictures go (null: the usual folder), and the other folders that hold some. */
  pictures: Folders;
  /** The same for recordings. */
  sounds: Folders;
  /** Offer the models to other models as tools, at /mcp. */
  mcp: boolean;
  /** Which processor cores the engines use, where there are two kinds. */
  cores: CoreChoice;
}

export const DEFAULTS: Config = { port: 7411, language: "auto", updates: true, modelDirs: [], backends: {}, models: [], idleMinutes: 0, cores: "auto", agentGuide: true, pictures: { dir: null, seen: [] }, sounds: { dir: null, seen: [] }, mcp: true, agents: { opencode: { on: false, except: [] }, dsh: { on: false, except: [] }, pi: { on: false, except: [] } } };

const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string");

export function validateConfig(c: Config): Config {
  const fail = (m: string): never => { throw new UserError(m); };
  if (!Number.isInteger(c.port) || c.port < 1024 || c.port > 65535) fail(t`The port must be between 1024 and 65535.`);
  if (typeof c.language !== "string" || (c.language !== "auto" && !Object.hasOwn(LANGUAGES, c.language))) fail(t`The language is not valid.`);
  if (!strings(c.modelDirs)) fail(t`The list of folders is not valid.`);
  if (!c.backends || typeof c.backends !== "object" || Array.isArray(c.backends)) fail(t`The engine settings are not valid.`);
  if (!Array.isArray(c.models) || !c.models.every((m) => m && typeof m.id === "string" && typeof m.path === "string")) fail(t`The list of models is not valid.`);
  if (c.models.some((m) => m.sizes !== undefined && ![m.sizes?.added, m.sizes?.hidden].every((l) => Array.isArray(l) && l.every((s) => !sizeProblem(s))))) fail(t`The image sizes are not valid.`);
  if (typeof c.idleMinutes !== "number" || !(c.idleMinutes >= 0 && c.idleMinutes <= 10080)) fail(t`The idle time is not valid.`);
  const folders = (f: Folders) => f && (f.dir === null || typeof f.dir === "string") && strings(f.seen);
  if (!folders(c.pictures)) fail(t`The image folder is not valid.`);
  if (!folders(c.sounds)) fail(t`The recordings folder is not valid.`);
  if (typeof c.updates !== "boolean") fail(t`The updates option is not valid.`);
  if (!CORE_CHOICES.includes(c.cores)) fail(t`The processor option is not valid.`);
  if (typeof c.mcp !== "boolean") fail(t`The MCP option is not valid.`);
  if (typeof c.agentGuide !== "boolean") fail(t`The guide option is not valid.`);
  if (!c.agents || Object.keys(c.agents).some((k) => !AGENTS.includes(k as AgentId)) || !AGENTS.every((k) => typeof c.agents[k]?.on === "boolean" && strings(c.agents[k].except))) fail(t`The agent options are not valid.`);
  return c;
}

export class Store {
  readonly file: string;
  config: Config = structuredClone(DEFAULTS);
  /** Set when the file on disk was unreadable; it is kept as a copy. */
  warning?: string;
  private queue: Promise<unknown> = Promise.resolve();
  constructor(home: string) { this.file = path.join(home, "config.json"); }

  private loaded: Promise<void> | null = null;
  /** Read the file, once: the window and the core both ask at startup. */
  load(): Promise<void> { return this.loaded ??= this.read(); }

  private async read(): Promise<void> {
    const text = await fs.readFile(this.file, "utf8").catch((e) => { if (e.code === "ENOENT") return null; throw e; });
    setLanguage(this.config.language);
    if (text === null) return;
    try {
      const { syncOpencode, ...saved } = JSON.parse(text), base = structuredClone(DEFAULTS);
      if (typeof syncOpencode === "boolean") base.agents.opencode.on = syncOpencode; // how it was called before the others came
      // An agent that Quarry no longer knows must not make the whole file invalid.
      const known = saved.agents && Object.fromEntries(Object.entries(saved.agents).filter(([k]) => AGENTS.includes(k as AgentId)));
      this.config = validateConfig({ ...base, ...saved, agents: { ...base.agents, ...known } });
      setLanguage(this.config.language);
    }
    catch (e) {
      const copy = `${this.file}.corrotto-${Date.now()}`;
      await fs.copyFile(this.file, copy);
      this.warning = t`The settings could not be read (${(e as Error).message}). A copy is in ${copy}.`;
    }
  }

  /** Changes are applied one at a time, and only once they are valid and on disk. */
  update(change: (c: Config) => void): Promise<void> {
    const next = this.queue.then(async () => {
      const c = structuredClone(this.config);
      change(c);
      validateConfig(c);
      await writeAtomic(this.file, JSON.stringify(c, null, 2) + "\n");
      this.config = c;
      setLanguage(c.language);
    });
    this.queue = next.catch(() => {});
    return next;
  }
}
