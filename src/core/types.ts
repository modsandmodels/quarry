/** Everything a backend has to tell Quarry. See docs/backends.md. */
import type { CoreUse } from "./cores.ts";
import type { Accel } from "./packages.ts";
import type { ModelSizes } from "./sizes.ts";

export type Kind = "text" | "image" | "speech";
export type OptionValue = string | number | boolean;
export type Options = Record<string, OptionValue>;

export interface OptionSpec {
  key: string;
  label: string;
  type: "number" | "text" | "select" | "switch" | "path";
  default: OptionValue;
  choices?: string[];
  min?: number;
  max?: number;
  help?: string;
  /** Shown at once. Everything else waits under "Avanzate". */
  basic?: boolean;
  /** Which choices the engine's makers support, by model architecture. The others stay on offer, with a note beside them. */
  official?: Record<string, string[]>;
}

export interface Model {
  id: string;
  name: string;
  path: string;
  backend: string;
  kind: Kind;
  options: Options;
  sizeBytes: number;
  /** Largest context the file declares, when it does. */
  contextLength?: number;
  /** true/false when the file says so, undefined when unknown. */
  moe?: boolean;
  vision?: boolean;
  /** As the file names it. */
  architecture?: string;
  /** It may still load: something the user should know first. */
  notice?: string;
  /** As its file declares it. */
  license?: string;
  /** The engine answers one request at a time with this model, whatever it is asked. */
  single?: boolean;
  /** Picture sizes, for image models. */
  sizes?: ModelSizes;
  /** For voice models: which one it is, the languages it speaks and the voices that come with Quarry. */
  speech?: { family: string; languages: string[]; builtin: { id: string; name: string }[]; /** Acts out [stage directions]. */ cues: boolean };
  /** Why the model cannot be loaded, in words for the user. */
  problem?: string;
}

/** Used when neither the user nor the file asks for less: a model's full context can need more memory than its weights. */
export const DEFAULT_CONTEXT = 65_536;

/** The context the engine is started with, and the one clients are told. */
export const contextOf = (m: Model): number => Number(m.options.context) || Math.min(m.contextLength ?? DEFAULT_CONTEXT, DEFAULT_CONTEXT);

/** Measured values only. null means the engine did not report it. */
export interface Metrics {
  at: number | null;
  promptTps: number | null;
  decodeTps: number | null;
  promptTokens: number | null;
  cachedTokens: number | null;
  outputTokens: number | null;
  /** Share (0..1) of routed experts found in VRAM. */
  expertHit: number | null;
  expertPcie: number | null;
  expertSsd: number | null;
  /** Share (0..1) of drafted tokens that were accepted. */
  draftAccepted: number | null;
  live: { busy: boolean; phase: string | null; decodeTps: number | null } | null;
}

export type MetricName = "promptTps" | "decodeTps" | "expertHit" | "expertPcie" | "expertSsd" | "draftAccepted";

export interface Detection {
  installed: boolean;
  path?: string;
  version?: string;
  /** What to do when it is not installed. */
  hint?: string;
}

export interface LaunchContext {
  binary: string;
  model: Model;
  port: number;
  options: Options;
  /** What the installed package runs on, when Quarry installed it. */
  accel?: Accel;
  /** Which processor cores to use, where they differ and the user chose. */
  cores?: CoreUse;
  /** Folder of the system libraries Quarry downloaded for this engine. */
  libraries?: string;
}

export interface Launch {
  command: string;
  args: string[];
  cwd?: string;
  env?: Record<string, string>;
  /** For engines that only take their settings from a file: written beside config.json at every start and passed after `flag`. */
  config?: { flag: string; text: string };
}

export interface Health {
  ready: boolean;
  /** 0..1 when the engine reports load progress. */
  progress?: number;
  loadedGiB?: number;
}

export interface Backend {
  id: string;
  name: string;
  description: string;
  homepage: string;
  kind: Kind;
  /** What to select in the settings: an executable or a folder. */
  locate: "file" | "folder";
  options: OptionSpec[];
  /** Metrics this backend can report. Anything else is shown as not available. */
  metrics: MetricName[];
  /** The engine can run a model larger than free memory (it reads the rest from disk). */
  overflowsToDisk: boolean;
  /** Where it is published on GitHub, for engines Quarry can install. */
  repo?: string;
  /** Name of its executable, without ".exe". */
  program?: string;
  /** Kinds of package to choose before the usual ones. */
  prefer?: Accel[];
  /** How to build it with cmake, for copies that publish no packages. */
  build?: { target: string; cuda?: string[]; vulkan?: string[] };
  /** What its packages leave out and Quarry adds: a Python environment made by uv, and NVIDIA's cuBLAS. */
  needs?: { uv?: boolean; cublas?: boolean };
  /** The JSON file that describes it, for those added. */
  file?: string;
  /** The built-in engine it works like: itself, for that one. */
  like?: string;
  /** Added by the user, as a file in the backends folder. */
  added?: boolean;
  /** Models, by architecture, that the engine only runs one request at a time. */
  single?: RegExp;
  accepts(path: string): boolean;
  detect(configuredPath?: string): Promise<Detection>;
  launch(ctx: LaunchContext): Launch;
  health(baseUrl: string): Promise<Health>;
  /** For engines that push their load progress instead of answering `health` with it. Runs until aborted. */
  watchLoad?(baseUrl: string, signal: AbortSignal, onProgress: (progress: number) => void): Promise<void>;
  readMetrics?(baseUrl: string): Promise<Partial<Metrics>>;
}

export const NO_METRICS: Metrics = {
  at: null, promptTps: null, decodeTps: null, promptTokens: null, cachedTokens: null, outputTokens: null,
  expertHit: null, expertPcie: null, expertSsd: null, draftAccepted: null, live: null,
};

/** An error whose message is meant for the user. */
export class UserError extends Error {
  readonly status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}
