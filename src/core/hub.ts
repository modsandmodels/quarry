import { promises as fs } from "node:fs";
import path from "node:path";
import { UserError } from "./types.ts";
import { sections, unknownParts } from "./pack.ts";
import { eachLimited, writeAtomic } from "./util.ts";
import { t } from "./i18n.ts";

export interface HubFile { path: string; size: number; sha256: string }
/** One model as a person would choose it: a file, or all the parts of a split one. */
export interface HubChoice { name: string; size: number; files: HubFile[] }
export interface HubRepo { id: string; rev: string; url: string; gated: boolean; choices: HubChoice[]; projectors: HubFile[]; about: HubAbout }
/** What the repository says of itself. null when it does not. */
export interface HubAbout { downloads: number; likes: number; updated: string | null; license: string | null; /** Standard and free of conditions on use, commercial use included. */ open: boolean; architecture: string | null; parameters: number | null; context: number | null; vision: boolean; tags: string[] }
export interface HubResult { id: string; downloads: number; likes: number; gated: boolean; updated: string | null }

const REPO = /^[A-Za-z0-9][\w.-]*\/[A-Za-z0-9][\w.-]*$/;
/** Hugging Face's names for the licences that let anybody use a model for anything. */
const OPEN = new Set(["apache-2.0", "mit", "bsd", "bsd-2-clause", "bsd-3-clause", "isc", "unlicense", "cc0-1.0", "cc-by-4.0", "wtfpl", "zlib", "bsl-1.0"]);
const SORTS = new Set(["downloads", "trendingScore", "likes", "lastModified"]);
const README_MAX = 400_000, AVATAR_MAX = 3 << 20;
const text = (v: unknown) => (typeof v === "string" && v ? v : null), count = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null);
const next = (r: Response) => /<([^>]+)>;\s*rel="next"/.exec(r.headers.get("link") ?? "")?.[1] ?? null;

/** Group the parts of split models. Vision projectors and draft models are not models of their own. */
export function choicesOf(files: HubFile[]): { choices: HubChoice[]; projectors: HubFile[] } {
  const groups = new Map<string, HubFile[]>(), projectors: HubFile[] = [];
  const paths = new Set(files.map((f) => f.path));
  for (const f of files) {
    const base = path.posix.basename(f.path);
    if (/\.gguf$/i.test(base) && /mmproj/i.test(base)) { projectors.push(f); continue; }
    if (!/\.(gguf|basalt)$/i.test(base) || /^mtp-|imatrix/i.test(base)) continue;
    const split = /^(.*)-\d{5}-of-\d{5}\.gguf$/i.exec(f.path)?.[1], part = /^(.*)-(\d\d)\.basalt$/i.exec(f.path);
    const first = part && [`${part[1]}.basalt`, `${part[1]}-01.basalt`].find((p) => paths.has(p));
    const name = split ?? (first ? part![1]! : f.path.replace(/\.\w+$/, ""));
    groups.set(name, [...(groups.get(name) ?? []), f]);
  }
  const complete = ([, g]: [string, HubFile[]]) => { const of = /-of-(\d{5})\.gguf$/i.exec(g[0]!.path)?.[1]; return !of || g.length === Number(of); };
  const choices = [...groups].filter(complete).map(([name, g]) => ({ name, size: g.reduce((a, f) => a + f.size, 0), files: g.sort((a, b) => a.path.localeCompare(b.path)) }));
  return { choices: choices.sort((a, b) => a.size - b.size), projectors: projectors.sort((a, b) => a.size - b.size) };
}

/** At most the first `max` bytes of a reply. */
async function limited(r: Response, max: number): Promise<Buffer> {
  const parts: Uint8Array[] = [];
  let n = 0;
  if (r.body) for await (const c of r.body) { parts.push(c); if ((n += c.length) >= max) break; }
  return Buffer.concat(parts).subarray(0, max);
}

/** Hugging Face: searching, listing a repository, and the account for models that ask for one. */
export class Hub {
  base = "https://huggingface.co";
  user: string | null = null;
  private token: string | null = null;
  private readonly file: string;
  constructor(home: string) { this.file = path.join(home, "huggingface.json"); }

  async load(): Promise<void> {
    const s = await fs.readFile(this.file, "utf8").then(JSON.parse).catch(() => null);
    if (typeof s?.token === "string" && typeof s.user === "string") { this.token = s.token; this.user = s.user; }
  }

  /** The token goes to Hugging Face only: fetch drops it when a download moves to another host. */
  headers(token = this.token): Record<string, string> { return { "user-agent": "quarry", ...(token ? { authorization: `Bearer ${token}` } : {}) }; }

  async login(token: unknown): Promise<void> {
    if (typeof token !== "string" || !/^hf_\w{10,}$/.test(token.trim())) throw new UserError(t`A Hugging Face token starts with "hf_". Copy all of it.`);
    const own = token.trim(), who: any = await this.json("/api/whoami-v2", own);
    if (typeof who?.name !== "string") throw new UserError(t`Hugging Face did not recognise the token.`, 502);
    await writeAtomic(this.file, JSON.stringify({ token: own, user: who.name }) + "\n"); // readable by this user only, like Hugging Face's own tools
    this.token = own; this.user = who.name;
  }

  async logout(): Promise<void> { await fs.rm(this.file, { force: true }); this.token = null; this.user = null; }

  explain(status: number, repo?: string): UserError {
    if (status === 401 && !repo) return new UserError(t`Hugging Face does not accept the token. Create a new one.`, 401);
    if (status === 401 || status === 403) return new UserError(this.user ? t`To download ${repo ?? t`this model`}, first accept the terms on its Hugging Face page.` : t`${repo ?? t`This model`} does not exist, or needs you to sign in to Hugging Face.`, 403);
    if (status === 404) return new UserError(t`Not found on Hugging Face.`, 404);
    if (status === 429) return new UserError(t`Too many requests to Hugging Face. Try again in a few minutes.`, 429);
    return new UserError(t`Hugging Face answered with an error (${status}).`, 502);
  }

  private async get(url: string, token = this.token, repo?: string): Promise<Response> {
    const u = new URL(url, this.base);
    if (u.origin !== new URL(this.base).origin) throw new UserError(t`Invalid Hugging Face address.`, 502);
    const r = await fetch(u, { headers: this.headers(token), signal: AbortSignal.timeout(15_000) }).catch(() => { throw new UserError(t`Hugging Face is not answering. Check your connection.`, 502); });
    if (!r.ok) throw this.explain(r.status, repo);
    return r;
  }
  private async json(url: string, token = this.token, repo?: string): Promise<any> {
    return (await this.get(url, token, repo)).json().catch(() => { throw new UserError(t`The answer from Hugging Face cannot be read.`, 502); });
  }

  async search(text: string, format: string, sort: string, cursor: string | null): Promise<{ items: HubResult[]; next: string | null }> {
    if (format !== "gguf" && format !== "basalt") throw new UserError(t`Unknown format.`);
    if (!SORTS.has(sort)) throw new UserError(t`Unknown order.`);
    const p = new URLSearchParams({ filter: format, sort, direction: "-1", limit: "20" });
    if (text.trim()) p.set("search", text.trim());
    for (const f of ["downloads", "likes", "gated", "lastModified"]) p.append("expand[]", f);
    if (cursor) p.set("cursor", cursor);
    const r = await this.get(`/api/models?${p}`), list: any = await r.json().catch(() => null), more = next(r);
    if (!Array.isArray(list)) throw new UserError(t`The answer from Hugging Face cannot be read.`, 502);
    return {
      items: list.filter((m) => REPO.test(m?.id)).map((m) => ({ id: m.id, downloads: Number(m.downloads) || 0, likes: Number(m.likes) || 0, gated: Boolean(m.gated), updated: m.lastModified ?? null })),
      next: more && new URL(more, this.base).searchParams.get("cursor"),
    };
  }

  async repo(id: string, rev?: string): Promise<HubRepo> {
    if (!REPO.test(id)) throw new UserError(t`The name must look like "author/model".`);
    if (rev !== undefined && !/^[0-9a-f]{40}$/.test(rev)) throw new UserError(t`Invalid version.`);
    const info = await this.json(`/api/models/${id}`, this.token, id), sha = rev ?? info.sha;
    if (!/^[0-9a-f]{40}$/.test(sha)) throw new UserError(t`The answer from Hugging Face cannot be read.`, 502);
    const files = await this.files(id, sha);
    return { id, rev: sha, url: `${this.base}/${id}`, gated: Boolean(info.gated), ...choicesOf(files), about: {
      downloads: Number(info.downloads) || 0, likes: Number(info.likes) || 0, updated: text(info.lastModified), license: text(info.cardData?.license_name) ?? text(info.cardData?.license), open: !info.gated && !text(info.cardData?.license_name) && OPEN.has(String(info.cardData?.license)),
      architecture: text(info.gguf?.architecture), parameters: count(info.gguf?.total), context: count(info.gguf?.context_length), vision: info.pipeline_tag === "image-text-to-text",
      tags: Array.isArray(info.tags) ? info.tags.filter((t: unknown) => typeof t === "string") : [],
    } };
  }

  /** Every large file of a repository at one version. */
  private async files(id: string, sha: string): Promise<HubFile[]> {
    const files: HubFile[] = [];
    let url: string | null = `/api/models/${id}/tree/${sha}?recursive=true`;
    for (let page = 0; url && page < 20; page++) {
      const r: Response = await this.get(url, this.token, id), list: any = await r.json().catch(() => null);
      if (!Array.isArray(list)) throw new UserError(t`The answer from Hugging Face cannot be read.`, 502);
      for (const f of list) if (f?.type === "file" && typeof f.path === "string" && /^[0-9a-f]{64}$/.test(f.lfs?.oid) && Number.isSafeInteger(f.lfs.size)) files.push({ path: f.path, size: f.lfs.size, sha256: f.lfs.oid });
      url = next(r);
    }
    return files;
  }

  /** These files, as their repositories have them now. */
  async wanted(list: { repo: string; path: string }[]): Promise<(HubFile & { repo: string; rev: string })[]> {
    const repos = new Map(await Promise.all([...new Set(list.map((f) => f.repo))].map(async (id) => {
      const { sha } = await this.json(`/api/models/${id}`, this.token, id);
      if (!/^[0-9a-f]{40}$/.test(sha)) throw new UserError(t`The answer from Hugging Face cannot be read.`, 502);
      return [id, { rev: sha as string, files: await this.files(id, sha) }] as const;
    })));
    return list.map(({ repo, path: p }) => {
      const r = repos.get(repo)!, f = r.files.find((x) => x.path === p);
      if (!f) throw new UserError(t`${p} is no longer in ${repo}.`, 404);
      return { ...f, repo, rev: r.rev };
    });
  }

  private heads = new Map<string, Promise<string[]>>();
  /** What a .basalt is made of, from its first 64 KiB. Files never change under the same version, so each is read once. */
  private parts(id: string, rev: string, file: string): Promise<string[]> {
    const url = this.fileUrl(id, rev, file);
    let h = this.heads.get(url);
    if (!h) {
      if (this.heads.size >= 500) this.heads.delete(this.heads.keys().next().value!);
      this.heads.set(url, h = (async () => {
        const r = await fetch(url, { headers: { ...this.headers(), range: "bytes=0-65535" }, signal: AbortSignal.timeout(15_000) });
        if (!r.ok) { await r.body?.cancel(); throw this.explain(r.status, id); }
        return sections(await limited(r, 65_536));
      })());
      h.catch(() => this.heads.delete(url));
    }
    return h;
  }

  /** Versions that the engine here does not fully know, with the parts that are new to it. */
  async newer(id: string, rev: string, program: string): Promise<Record<string, string[]>> {
    const { choices } = await this.repo(id, rev), out: Record<string, string[]> = {};
    await eachLimited(choices.filter((c) => c.files[0]!.path.endsWith(".basalt")).slice(0, 60), 6, async (c) => {
      const unread = await this.parts(id, rev, c.files[0]!.path).then((p) => unknownParts(program, p), () => []);
      if (unread.length) out[c.name] = unread;
    });
    return out;
  }

  /** The description as its author wrote it, without the header meant for the site. Untrusted: the window cleans it. */
  async readme(id: string, rev: string): Promise<string> {
    if (!REPO.test(id) || !/^[0-9a-f]{40}$/.test(rev)) throw new UserError(t`Invalid repository.`);
    const r = await fetch(this.fileUrl(id, rev, "README.md"), { headers: this.headers(), signal: AbortSignal.timeout(15_000) }).catch(() => { throw new UserError(t`Hugging Face is not answering. Check your connection.`, 502); });
    if (r.status === 404) { await r.body?.cancel(); return ""; }
    if (!r.ok) { await r.body?.cancel(); throw this.explain(r.status, id); }
    return (await limited(r, README_MAX)).toString("utf8").replace(/^\uFEFF?---\r?\n[\s\S]*?\r?\n---\r?\n/, "");
  }

  private avatars = new Map<string, Promise<{ type: string; data: Buffer } | null>>();
  /** An author's picture, asked for once. The window never contacts other sites by itself. */
  avatar(name: string): Promise<{ type: string; data: Buffer } | null> {
    if (!/^[A-Za-z0-9][\w.-]*$/.test(name)) return Promise.resolve(null);
    let a = this.avatars.get(name);
    if (!a) {
      if (this.avatars.size >= 300) this.avatars.delete(this.avatars.keys().next().value!);
      this.avatars.set(name, a = this.findAvatar(name).catch(() => { this.avatars.delete(name); return null; }));
    }
    return a;
  }
  private async findAvatar(name: string): Promise<{ type: string; data: Buffer } | null> {
    for (const kind of ["organizations", "users"]) {
      const r = await fetch(`${this.base}/api/${kind}/${name}/overview`, { headers: { "user-agent": "quarry" }, signal: AbortSignal.timeout(10_000) });
      if (!r.ok) { await r.body?.cancel(); if (r.status === 404) continue; throw new Error(String(r.status)); }
      const u = URL.parse(String((await r.json() as any).avatarUrl), this.base);
      if (!u || (u.origin !== new URL(this.base).origin && !(u.protocol === "https:" && u.hostname.endsWith(".huggingface.co")))) return null;
      const i = await fetch(u, { headers: { "user-agent": "quarry" }, signal: AbortSignal.timeout(10_000) }), type = i.headers.get("content-type")?.split(";")[0] ?? "";
      if (!i.ok || !/^image\/(png|jpeg|webp|gif)$/.test(type)) { await i.body?.cancel(); return null; }
      const data = await limited(i, AVATAR_MAX);
      return data.length < AVATAR_MAX ? { type, data } : null;
    }
    return null;
  }

  fileUrl(repo: string, rev: string, file: string): string { return `${this.base}/${repo}/resolve/${rev}/${file.split("/").map(encodeURIComponent).join("/")}`; }
}
