import { getFile } from "./fetch-file.ts";
import { t } from "./i18n.ts";
import type { Asset } from "./packages.ts";
import { UserError } from "./types.ts";

export interface Release { tag: string; name: string; at: string; notes: string; url: string; trial: boolean; assets: Asset[] }
export interface Commit { sha: string; at: string; title: string }
export interface Repo { name: string; description: string; branch: string; /** The project it was copied from, all the way up. */ source: string | null }

export const REPO = /^[A-Za-z0-9][\w.-]*\/[A-Za-z0-9_.-]+$/;
const KEEP_MS = 5 * 60_000;

/** "owner/name" out of whatever was pasted: an address, one of its pages, or the name alone. */
export function repoOf(text: unknown): string {
  const s = typeof text === "string" ? text.trim() : "", m = /^(?:(?:https?:\/\/)?(?:www\.)?github\.com\/|git@github\.com:)?([^/\s]+\/[^/\s?#]+)/i.exec(s), name = m?.[1]?.replace(/\.git$/i, "");
  if (!name || /\s/.test(s) || !REPO.test(name) || (/^https?:/i.test(s) && !/^https?:\/\/(www\.)?github\.com\//i.test(s))) throw new UserError(t`Paste a GitHub address, such as https://github.com/owner/name.`);
  return name;
}

/** The public part of GitHub, read without an account. It allows 60 questions an hour, so answers are kept for a while. */
export class GitHub {
  base = "https://api.github.com";
  site = "https://github.com";
  raw = "https://raw.githubusercontent.com";
  readonly headers = { "user-agent": "quarry", accept: "application/vnd.github+json" };
  private readonly kept = new Map<string, { at: number; value: Promise<any> }>();

  explain(status: number): UserError {
    if (status === 404 || status === 451) return new UserError(t`Not found on GitHub.`, 404);
    if (status === 403 || status === 429) return new UserError(t`GitHub allows a limited number of requests. Try again in an hour.`, 429);
    return new UserError(t`GitHub answered with an error (${status}).`, 502);
  }

  private ask(path: string, fresh = false): Promise<any> {
    const old = this.kept.get(path);
    if (old && !fresh && Date.now() - old.at < KEEP_MS) return old.value;
    const value = (async () => {
      const r = await fetch(this.base + path, { headers: this.headers, signal: AbortSignal.timeout(15_000) }).catch(() => { throw new UserError(t`GitHub is not answering. Check your connection.`, 502); });
      if (!r.ok) { await r.body?.cancel(); throw this.explain(r.status); }
      return r.json().catch(() => { throw new UserError(t`The answer from GitHub cannot be read.`, 502); });
    })();
    this.kept.set(path, { at: Date.now(), value });
    value.catch(() => { if (this.kept.get(path)?.value === value) this.kept.delete(path); });
    return value;
  }

  async repo(name: string): Promise<Repo> {
    const r = await this.ask(`/repos/${name}`);
    return { name: String(r.full_name ?? name), description: String(r.description ?? ""), branch: String(r.default_branch ?? "main"), source: typeof r.source?.full_name === "string" ? r.source.full_name : null };
  }

  /** Newest first. */
  async releases(name: string, fresh = false): Promise<Release[]> {
    const list = await this.ask(`/repos/${name}/releases?per_page=20`, fresh);
    if (!Array.isArray(list)) throw new UserError(t`The answer from GitHub cannot be read.`, 502);
    return list.filter((r) => r && !r.draft && typeof r.tag_name === "string" && typeof r.published_at === "string").map((r) => ({
      tag: r.tag_name, name: String(r.name || r.tag_name), at: r.published_at, notes: String(r.body ?? "").slice(0, 200_000), url: String(r.html_url ?? ""), trial: r.prerelease === true,
      assets: (Array.isArray(r.assets) ? r.assets : []).filter((a: any) => a?.state !== "starter" && typeof a?.name === "string" && Number.isSafeInteger(a.size) && a.size > 0 && this.trusted(a.browser_download_url))
        .map((a: any) => ({ name: a.name, size: a.size, url: a.browser_download_url, sha256: /^sha256:([0-9a-f]{64})$/.exec(a.digest ?? "")?.[1] ?? null })),
    })).sort((a, b) => b.at.localeCompare(a.at));
  }
  private trusted(url: unknown): boolean {
    const u = typeof url === "string" ? URL.parse(url) : null;
    return u !== null && (u.origin === "https://github.com" || u.origin === new URL(this.base).origin);
  }

  /** The latest changes on the main branch, down to the one already here when it is recent. */
  async commits(name: string, branch: string, fresh = false): Promise<Commit[]> {
    const list = await this.ask(`/repos/${name}/commits?sha=${encodeURIComponent(branch)}&per_page=30`, fresh);
    if (!Array.isArray(list)) throw new UserError(t`The answer from GitHub cannot be read.`, 502);
    return list.filter((c) => /^[0-9a-f]{40}$/.test(c?.sha)).map((c) => ({ sha: c.sha, at: String(c.commit?.committer?.date ?? ""), title: String(c.commit?.message ?? "").split("\n")[0]!.slice(0, 300) }));
  }

  /** A small file of the repository, or null. */
  async file(name: string, file: string): Promise<string | null> {
    const r = await getFile(`${this.raw}/${name}/HEAD/${file}`, { "user-agent": "quarry" }, AbortSignal.timeout(15_000)).catch(() => null);
    if (r?.statusCode !== 200) { r?.destroy(); return null; }
    let text = "";
    for await (const c of r) if ((text += c).length > 100_000) { r.destroy(); return null; }
    return text;
  }
}
