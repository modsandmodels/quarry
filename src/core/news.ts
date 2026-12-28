import pkg from "../../package.json" with { type: "json" };
import type { GitHub } from "./github.ts";
import { VERSION } from "./version.ts";

export interface News { version: string; at: string; notes: string; url: string }
const parts = (v: string) => v.replace(/^v/, "").split(".").map(Number);
/** Whether version a comes after version b. */
export const newer = (a: string, b: string): boolean => {
  const x = parts(a), y = parts(b);
  if (x.length !== 3 || x.some((n) => !Number.isInteger(n))) return false;
  const i = x.findIndex((n, k) => n !== y[k]);
  return i >= 0 && x[i]! > (y[i] ?? 0);
};

/** Tells of a new Quarry. Installing it is left to the user. */
export class Newspaper {
  found: News | null = null;
  repo: string = pkg.repository;
  private readonly github: GitHub;
  constructor(github: GitHub) { this.github = github; }
  async check(): Promise<void> {
    const list = await this.github.releases(this.repo, true).catch((e) => { if (e.status === 404) return []; throw e; });
    const r = list.find((x) => !x.trial && newer(x.tag, VERSION));
    this.found = r ? { version: r.tag.replace(/^v/, ""), at: r.at, notes: r.notes, url: r.url } : null;
  }
}
