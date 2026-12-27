import { promises as fs } from "node:fs";
import path from "node:path";
import { AGENTS, type AgentId, type AgentSetting } from "./agents.ts";
import { type SizeChoice, sizeProblem } from "./sizes.ts";
import type { Options } from "./types.ts";
import { UserError } from "./types.ts";
import { writeAtomic } from "./util.ts";

export interface SavedModel { id: string; path: string; name?: string; backend?: string; options?: Options; hidden?: boolean; added?: boolean; sizes?: SizeChoice; /** The size last picked for it. */ size?: string }
export interface Folders { dir: string | null; seen: string[] }
export interface Config {
  port: number;
  /** Folders scanned for models. */
  modelDirs: string[];
  /** Where each backend is installed. */
  backends: Record<string, { path?: string }>;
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
}

export const DEFAULTS: Config = { port: 7411, modelDirs: [], backends: {}, models: [], idleMinutes: 0, agentGuide: true, pictures: { dir: null, seen: [] }, sounds: { dir: null, seen: [] }, mcp: true, agents: { opencode: { on: false, except: [] }, dsh: { on: false, except: [] }, pi: { on: false, except: [] } } };

const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string");

export function validateConfig(c: Config): Config {
  const fail = (m: string): never => { throw new UserError(m); };
  if (!Number.isInteger(c.port) || c.port < 1024 || c.port > 65535) fail("La porta deve essere tra 1024 e 65535.");
  if (!strings(c.modelDirs)) fail("L'elenco delle cartelle non è valido.");
  if (!c.backends || typeof c.backends !== "object" || Array.isArray(c.backends)) fail("La configurazione dei backend non è valida.");
  if (!Array.isArray(c.models) || !c.models.every((m) => m && typeof m.id === "string" && typeof m.path === "string")) fail("L'elenco dei modelli non è valido.");
  if (c.models.some((m) => m.sizes !== undefined && ![m.sizes?.added, m.sizes?.hidden].every((l) => Array.isArray(l) && l.every((s) => !sizeProblem(s))))) fail("I formati delle immagini non sono validi.");
  if (typeof c.idleMinutes !== "number" || !(c.idleMinutes >= 0 && c.idleMinutes <= 10080)) fail("Il tempo di inattività non è valido.");
  const folders = (f: Folders) => f && (f.dir === null || typeof f.dir === "string") && strings(f.seen);
  if (!folders(c.pictures)) fail("La cartella delle immagini non è valida.");
  if (!folders(c.sounds)) fail("La cartella degli audio non è valida.");
  if (typeof c.mcp !== "boolean") fail("L'opzione degli strumenti MCP non è valida.");
  if (typeof c.agentGuide !== "boolean") fail("L'opzione della guida non è valida.");
  if (!c.agents || Object.keys(c.agents).some((k) => !AGENTS.includes(k as AgentId)) || !AGENTS.every((k) => typeof c.agents[k]?.on === "boolean" && strings(c.agents[k].except))) fail("Le opzioni degli agenti non sono valide.");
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
    if (text === null) return;
    try {
      const { syncOpencode, ...saved } = JSON.parse(text), base = structuredClone(DEFAULTS);
      if (typeof syncOpencode === "boolean") base.agents.opencode.on = syncOpencode; // how it was called before the others came
      // An agent that Quarry no longer knows must not make the whole file invalid.
      const known = saved.agents && Object.fromEntries(Object.entries(saved.agents).filter(([k]) => AGENTS.includes(k as AgentId)));
      this.config = validateConfig({ ...base, ...saved, agents: { ...base.agents, ...known } });
    }
    catch (e) {
      const copy = `${this.file}.corrotto-${Date.now()}`;
      await fs.copyFile(this.file, copy);
      this.warning = `La configurazione non era leggibile (${(e as Error).message}). Una copia è in ${copy}.`;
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
    });
    this.queue = next.catch(() => {});
    return next;
  }
}
