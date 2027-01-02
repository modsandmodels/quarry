import type { Offer, Offers } from "../core/engines.ts";
import { $, apply, button, call, esc, go, n, put, state, time, toast } from "./app.ts";
import { language, t } from "../core/i18n.ts";
import { bar, controls, doing, fit, progress } from "./hub.ts";
import { markdown } from "./markdown.ts";

type Row = NonNullable<typeof state>["backends"][number];
const row = (id: string): Row | undefined => state!.backends.find((b) => b.id === id);
const size = (bytes: number) => (bytes < 1e9 ? `${n(Math.max(1, bytes / 1e6))} MB` : `${n(bytes / 1e9, 1)} GB`);
const day = (iso: string) => new Date(iso).toLocaleDateString(language(), { dateStyle: "medium" });

function status(b: Row): string {
  const d = b.detection, i = b.installed;
  if (!d.installed) return `<div class="small ${b.repo ? "dim" : "warn"}">${b.repo && !b.configuredPath ? t`Not installed` : esc(d.hint ?? t`Not installed`)}</div>`;
  return `<div class="small"><span class="ok">${t`Installed`}</span><span class="dim">${[i ? i.tag : d.version ?? "", i?.variant ?? "", i ? "" : t`in a folder of yours`].filter(Boolean).map((x) => ` · ${esc(x)}`).join("")}</span>${b.update ? ` · <span class="warn">${t`${esc(b.update.tag)} is out`}</span>` : ""}</div>`;
}

const PHASES = { download: t`Downloading`, check: t`Checking`, unpack: t`Unpacking`, python: t`Preparing Python`, source: t`Reading the sources`, build: t`Building` };
function working(): string {
  const j = state!.job!, part = j.totalBytes ? j.doneBytes / j.totalBytes : null;
  const more = j.phase === "download" ? [part === null ? "" : `${n(Math.floor(part * 100))}%`, size(j.totalBytes), j.etaMs === null ? "" : t`about ${time(j.etaMs)} left`] : j.phase === "build" ? [part === null ? "" : `${n(Math.floor(part * 100))}%`, t`${time(Date.now() - j.since)} so far`] : [];
  return `<div class="small dim">${[PHASES[j.phase], ...more].filter(Boolean).join(" · ")}</div>${part === null ? "" : `<div class="bar slim"><i style="width:${(part * 100).toFixed(1)}%"></i></div>`}`;
}

export function engines() {
  const s = state!;
  put("view", `<div class="row title"><h2 class="grow">${t`Engines`}</h2>${s.backends.some((b) => b.installed) ? button("engineCheck", "", s.checking ? t`Checking…` : t`Check for updates`, "quiet", s.checking ? "disabled" : "") : ""}${button("engineAdd", "", t`Add from GitHub`, "quiet")}</div>
  <p class="dim under">${t`Engines run the models. Install only the ones you need.`}</p><div class="list">${s.backends.map((b) => {
    const busy = s.job?.id === b.id, off = s.job ? "disabled" : "";
    const act = busy ? button("engineCancel", "", t`Cancel`) : !b.repo ? `${b.homepage ? `<a class="button" href="${esc(b.homepage)}" target="_blank" rel="noreferrer">${t`Website`}</a>` : ""}${button("locate", b.id, b.detection.installed ? t`Change folder` : t`Choose folder`)}`
      : b.update && b.installed ? `${button("engine", b.id, t`What's new`, "quiet")}${button("engineUpdate", b.id, t`Update`, "primary", off)}` : b.detection.installed ? button("engine", b.id, t`Details`, "quiet") : button("engine", b.id, t`Install`, "", off);
    return `<div class="row"><div class="grow"><div>${esc(b.name)}</div><div class="dim small">${esc(b.description)}</div>${busy ? working() : status(b)}</div><div class="actions">${act}</div></div>`;
  }).join("")}</div>`);
}

/** Versions, what is new in them, and the package to install. */
export async function engine(id: string) {
  const b = row(id)!, d = $<HTMLDialogElement>("dialog");
  let o: Offers;
  d.onclose = null;
  d.innerHTML = `<h1>${esc(b.name)}</h1><p class="dim" style="margin:16px 0">${t`Reading GitHub…`}</p><button type="button" data-act="close">${t`Close`}</button>`;
  if (!d.open) d.showModal();
  const mine = d.firstElementChild;
  try { o = await call("GET", `/api/engines/${encodeURIComponent(id)}`); }
  catch (e) { // what does not need GitHub goes on working
    if (d.firstElementChild === mine) d.innerHTML = `<h1>${esc(b.name)}</h1><p class="warn" style="margin:16px 0">${esc((e as Error).message)}</p><form><div class="row"><button type="button" data-act="close">${t`Close`}</button><span class="grow"></span>${button("locate", id, t`Choose folder`, "quiet")}${b.installed || b.added ? button("engineRemove", id, t`Remove`, "quiet") : ""}</div></form>`;
    return;
  }
  if (!d.open || d.firstElementChild !== mine) return;
  const now = o.installed, source = o.source, fresh = now && !now.commit ? o.releases.filter((r) => r.at > now.at) : [];
  d.innerHTML = `<form><div class="row"><h1 class="grow">${esc(b.name)}</h1><a class="button quiet" href="${esc(o.url)}" target="_blank" rel="noreferrer">GitHub</a></div>
  <p class="dim small">${now ? `${t`Installed: ${esc([now.tag, now.variant].filter(Boolean).join(" · "))}`} · ${day(now.at)}` : b.detection.installed ? t`Installed in a folder of yours: ${esc(b.configuredPath ?? b.detection.path ?? "")}. Quarry can install its own copy, and keep it up to date.` : esc(b.description)}</p>
  ${o.releases.length ? `<div class="form"><label>${t`Version`}<select name="tag">${o.releases.map((r) => `<option value="${esc(r.tag)}">${esc(r.tag)} · ${day(r.at)}</option>`).join("")}</select></label><label>${t`Package`}<select name="package"></select></label></div>` : ""}
  ${source ? `<p style="margin-top:16px">${o.releases.length ? "" : `${t`This project publishes nothing ready for this computer.`} `}${source.missing.length ? `<span class="warn">${t`To build it from the sources, install first: ${esc(source.missing.join(", "))}.`}</span>` : t`Quarry builds it here from the sources, for ${source.with}. It takes some minutes, and the computer will be busy.`}</p>` : !o.releases.length ? `<p class="warn" style="margin-top:16px">${t`This project publishes nothing ready for this computer.`}</p>` : ""}
  ${o.extras.length ? `<p class="dim small">${t`It also needs: ${o.extras.map((x) => `${esc(x.name)} (${size(x.size)}${x.license ? `, <a href="${esc(x.license)}" target="_blank" rel="noreferrer">${t`licence`}</a>` : ""})`).join(", ")}. Quarry downloads it once, from who publishes it.`}</p>` : ""}
  <div id="engineNotes" class="notes"></div><p class="bad" id="formError" role="alert"></p>
  <div class="row"><button class="primary" id="engineGo"></button><button type="button" data-act="close">${t`Close`}</button><span class="grow"></span>${button("locate", id, t`Choose folder`, "quiet")}${now || b.added ? button("engineRemove", id, t`Remove`, "quiet") : ""}</div></form>`;
  const form = d.querySelector("form")!, tag = form.elements.namedItem("tag") as HTMLSelectElement | null, pack = form.elements.namedItem("package") as HTMLSelectElement | null, start = $<HTMLButtonElement>("engineGo");
  const chosen = (): Offer | undefined => o.releases.find((r) => r.tag === tag?.value);
  const notes = () => {
    const box = $("engineNotes"), r = chosen(), several = r && r.tag === o.best?.tag && fresh.length > 1 ? fresh : r ? [r] : [];
    box.replaceChildren(); box.scrollTop = 0;
    const title = (text: string) => { const h = document.createElement("h2"); h.textContent = text; box.append(h); };
    for (const x of several) {
      title(several.length > 1 ? `${x.tag} · ${day(x.at)}` : t`What's new`);
      const body = document.createElement("div");
      body.className = "readme";
      if (x.notes.trim()) body.append(markdown(x.notes, `${o.url}/`)); else body.textContent = t`The author wrote nothing about this version.`;
      box.append(body);
    }
    if (!r && source) {
      const known = source.commits.findIndex((c) => c.sha === now?.commit), list = document.createElement("ul"), latest = known < 0 ? source.commits.slice(0, 12) : source.commits.slice(0, known);
      title(latest.length ? t`Latest changes` : t`Nothing new since the version you have.`);
      list.className = "readme";
      for (const c of latest) { const li = document.createElement("li"); li.textContent = c.title; list.append(li); }
      box.append(list);
    }
  };
  const label = () => {
    const r = chosen(), p = r?.packages.find((x) => x.name === pack!.value), same = now && r?.tag === now.tag, busy = state!.job !== null;
    const verb = !r ? (now?.commit ? (source?.commits[0]?.sha === now.commit ? t`Build again` : t`Update`) : t`Build and install`) : same ? t`Install again` : now ? (r.at > now.at ? t`Update` : t`Go back to this one`) : t`Install`;
    start.textContent = p ? `${verb} · ${size(p.size + o.extras.reduce((a, x) => a + x.size, 0))}` : verb;
    start.disabled = busy || (!r && (!source || source.missing.length > 0));
  };
  const packages = () => {
    const r = chosen();
    if (pack && r) {
      const best = r.tag === o.best?.tag ? o.best.package : r.packages[0]!.name;
      pack.innerHTML = r.packages.map((p) => `<option value="${esc(p.name)}" title="${esc(p.name)}">${esc(p.variant || (r.packages.length > 1 ? p.name.replace(/\.(tar\.\w+|tgz|zip)$/, "") : t`The only one`))} · ${size(p.size)}${p.name === best && r.packages.length > 1 ? ` · ${t`recommended`}` : ""}</option>`).join("");
      pack.value = best;
    }
    notes(); label();
  };
  if (tag) { if (o.best && !now?.commit) tag.value = o.best.tag; tag.onchange = packages; pack!.onchange = label; }
  packages();
  form.onsubmit = async (ev) => {
    ev.preventDefault();
    start.disabled = true;
    try { apply(await call("POST", `/api/engines/${encodeURIComponent(id)}`, tag ? { tag: tag.value, package: pack!.value } : { source: o.source?.commits[0]?.sha ?? true })); d.close(); }
    catch (e) { $("formError").textContent = (e as Error).message; label(); }
  };
}

function add() {
  const d = $<HTMLDialogElement>("dialog"), known = state!.backends.filter((b) => b.repo && !b.added);
  d.onclose = null;
  d.innerHTML = `<form><h1>${t`Add an engine from GitHub`}</h1><p class="dim">${t`A copy of llama.cpp or of another engine Quarry knows, or any project with a quarry.json.`}</p>
  <div class="form"><label class="wide">${t`Address`}<input name="repo" placeholder="https://github.com/owner/name" autocomplete="off" spellcheck="false" required></label><label>${t`Works like`}<select name="like"><option value="">${t`Find out by itself`}</option>${known.map((b) => `<option value="${esc(b.id)}">${esc(b.name)}</option>`).join("")}</select></label></div>
  <p class="warn small">${t`An engine is a program that runs on your computer with your permissions. Add only projects you trust.`}</p>
  <p class="bad" id="formError" role="alert"></p><div class="row"><button class="primary">${t`Continue`}</button><button type="button" data-act="close">${t`Cancel`}</button></div></form>`;
  const form = d.querySelector("form")!, send = form.querySelector<HTMLButtonElement>("button.primary")!;
  form.onsubmit = async (ev) => {
    ev.preventDefault();
    send.disabled = true;
    const v = new FormData(form);
    try { const { id } = await call("POST", "/api/engines", { repo: v.get("repo"), like: v.get("like") || undefined }); apply(await call("GET", "/api/state")); await engine(id); }
    catch (e) { const p = document.getElementById("formError"); if (p) p.textContent = (e as Error).message; send.disabled = false; }
  };
  if (!d.open) d.showModal();
}

let seen = 0;
/** Tell the user how it went, on whatever page they are. */
export function engineDone() {
  const r = state!.installedLast;
  if (!r || r.n === seen) return;
  const first = seen === 0 && !r.error;
  seen = r.n;
  if (r.error) toast(`${row(r.id)?.name ?? r.id}: ${r.error}`); else if (!first) toast(t`${row(r.id)?.name ?? r.id} ${r.tag} is ready.`);
}

const step = (i: number, done: boolean, title: string, text: string, act: string) => `<li class="row ${done ? "done" : ""}"><span class="step" aria-hidden="true">${done ? "✓" : i}</span><div class="grow"><div>${title}</div>${text}</div><div class="actions">${act}</div></li>`;
const dim = (x: string) => `<div class="dim small">${x}</div>`;

/** Ready-made models of one kind, each downloaded whole and set up by Quarry. */
function sets(kind: string, primary: boolean): string {
  const s = state!;
  return s.sets.filter((x) => x.kind === kind).map((x) => {
    const d = s.downloads.find((i) => i.set === x.id && i.status !== "done"), f = fit(x.bytes, false);
    return `<div class="row"><div class="grow"><div>${esc(x.name)}</div><div class="dim small">${esc(x.about)}</div><div class="small ${d?.status === "error" ? "bad" : "dim"}">${d ? `${n(Math.floor(progress(d) * 100))}% · ${esc(doing(d))}` : `${size(x.bytes)} · <span class="${f.cls}" title="${esc(f.help)}">${f.text}</span> · <a href="${esc(x.license.url)}" target="_blank" rel="noreferrer">${esc(x.license.name)}</a>${x.license.free ? "" : ` · <span class="warn">${t`it sets conditions, read them first`}</span>`}`}</div>${d ? bar(d) : ""}</div><div class="actions">${d ? controls(d) : x.here ? `<span class="dim small">${t`Downloaded`}</span>` : button("setGet", x.id, t`Download`, primary && f.rank <= 1 ? "primary" : "", f.rank > 3 ? "disabled" : "")}</div></div>`;
  }).join("");
}

/** What a page for images or voice needs before it can work. */
export function starter(kind: "image" | "speech"): string {
  const s = state!, b = s.backends.find((x) => x.kind === kind && !x.added)!, ready = s.backends.some((x) => x.kind === kind && x.detection.installed), busy = s.job?.id === b.id;
  return `<ol class="list steps">${step(1, ready, t`The engine`, busy ? working() : dim(ready ? esc(b.name) : `${esc(b.name)}. ${esc(b.description)}`), busy ? button("engineCancel", "", t`Cancel`) : ready ? "" : button("engine", b.id, t`Install`, "primary", s.job ? "disabled" : ""))}
  ${step(2, false, t`A model`, dim(t`Quarry downloads every file it needs and sets it up. Or add one you already have.`), button("addFile", "", t`Add a file`, "quiet"))}</ol><div class="list">${sets(kind, ready)}</div>`;
}
/** The same list, when there is already a model. */
function moreSets(kind: string) {
  const d = $<HTMLDialogElement>("dialog");
  d.onclose = null;
  d.innerHTML = `<h1>${t`Get models`}</h1><div class="list">${sets(kind, false)}</div><div class="row"><button type="button" data-act="close">${t`Close`}</button><span class="grow"></span>${button("addFile", "", t`Add a file`, "quiet")}</div>`;
  if (!d.open) d.showModal();
}
export const setActions: Record<string, (arg: string) => unknown> = {
  sets: moreSets,
  setGet: async (id) => {
    if (!state!.settings.modelDirs.length) apply(await call("PATCH", "/api/settings", { modelDirs: [state!.settings.suggestedDir] }));
    await call("POST", "/api/hub/sets", { id });
    const d = $<HTMLDialogElement>("dialog");
    if (d.open) { d.close(); toast(t`Downloading. The bar on the left shows how it goes.`); }
  },
};

/** The first steps, until there is a model. */
export function welcome(): string {
  const s = state!, runs = s.backends.filter((b) => b.kind === "text" && b.detection.installed), dirs = s.settings.modelDirs, busy = s.job && s.backends.find((b) => b.id === s.job!.id);
  return `<h2>${t`Three steps to start`}</h2><ol class="list steps">${step(1, runs.length > 0, t`An engine to run the models`, busy ? working() : dim(runs.length ? runs.map((b) => esc(b.name)).join(", ") : t`llama.cpp runs GGUF models on almost any computer.`), busy ? button("engineCancel", "", t`Cancel`) : runs.length ? button("tab", "backends", t`Engines`, "quiet") : `${button("engine", "llama.cpp", t`Install`, "primary")}${button("tab", "backends", t`Others`, "quiet")}`)}
  ${step(2, dirs.length > 0, t`A folder for the models`, dim(dirs.length ? dirs.map(esc).join(", ") : t`If you already have some, choose their folder: Quarry leaves the files where they are.`), dirs.length ? button("addDir", "", t`Add folder`, "quiet") : `${button("useDir", s.settings.suggestedDir, t`Use ${esc(s.settings.suggestedDir.replace(/^\/.*\//, "~/"))}`, runs.length ? "primary" : "", `title="${esc(s.settings.suggestedDir)}"`)}${button("addDir", "", t`Choose a folder`, "quiet")}`)}
  ${step(3, false, t`A model`, dim(t`Quarry marks the versions that fit in your memory.`), `${button("tab", "hub", t`Get models`, runs.length && dirs.length ? "primary" : "")}${button("addFile", "", t`Add a file`, "quiet")}`)}</ol>`;
}

/** A new Quarry, said in the sidebar and explained when asked. */
export function news() {
  const v = state!.news;
  const u = state!.update, whats = (text: string, cls = "") => `<button type="button" class="${cls}" data-act="news" data-key="news">${text}</button>`;
  put("navNews", !v ? "" : u?.status === "ready" ? `<button type="button" class="ready" data-act="restart" data-key="restart"><strong>${t`Quarry ${esc(u.version)} is ready`}</strong><span>${t`Click here to restart`}</span></button>`
    : u?.status === "downloading" ? `<div class="row"><span class="grow">${t`Updating`} · ${n(Math.floor(u.progress * 100))}%</span>${button("updateCancel", "", t`Cancel`, "quiet")}</div><div class="bar slim"><i style="width:${(u.progress * 100).toFixed(0)}%"></i></div>`
    : `${whats(t`Quarry ${esc(v.version)} is out`, "quiet")}${u?.error ? `<p class="bad small">${esc(u.error)}</p>` : ""}${v.possible ? button("update", "", u?.error ? t`Try again` : t`Update`, "primary") : ""}`);
}
function openNews() {
  const v = state!.news, d = $<HTMLDialogElement>("dialog");
  if (!v) return;
  d.onclose = null;
  d.innerHTML = `<h1>Quarry ${esc(v.version)}</h1><p class="dim small">${t`You have ${esc(state!.version)}`} · ${day(v.at)}</p><div class="notes" id="newsText"></div><div class="row">${!v.possible ? `<a class="button primary" href="${esc(v.url)}" target="_blank" rel="noreferrer">${t`Download page`}</a>` : state!.update && state!.update.status !== "error" ? "" : button("update", "", t`Update`, "primary")}<button type="button" data-act="close">${t`Close`}</button></div>`;
  const body = document.createElement("div");
  body.className = "readme";
  body.append(markdown(v.notes, v.url));
  $("newsText").append(body);
  d.showModal();
}

export const engineActions: Record<string, (arg: string) => unknown> = {
  engine, engineAdd: add, news: openNews,
  update: async () => { await call("POST", "/api/update"); $<HTMLDialogElement>("dialog").close(); },
  updateCancel: () => call("POST", "/api/update/cancel"),
  updateCheck: async () => { apply(await call("POST", "/api/update/check")); if (state!.news) openNews(); else toast(t`Quarry is up to date.`); },
  restart: async () => {
    const s = state!, busy = s.engine.inFlight > 0 || !!s.drawing || !!s.speaking;
    if (busy && !confirm(t`Quarry is at work. Stop it and restart?`)) return;
    await call("POST", "/api/update/restart", { force: busy });
  },
  engineCheck: async () => { apply(await call("POST", "/api/engines/check")); if (!state!.backends.some((b) => b.update)) toast(t`The engines are up to date.`); },
  engineUpdate: async (id) => apply(await call("POST", `/api/engines/${encodeURIComponent(id)}`)),
  engineCancel: () => call("POST", "/api/engines/cancel"),
  engineRemove: async (id) => {
    const b = row(id)!;
    if (!confirm(b.added ? t`Remove ${b.name} from Quarry, with the files Quarry downloaded for it?` : t`Delete the copy of ${b.name} that Quarry installed?`)) return;
    apply(await call("DELETE", `/api/engines/${encodeURIComponent(id)}`)); $<HTMLDialogElement>("dialog").close(); go("backends");
  },
  useDir: async (dir) => apply(await call("PATCH", "/api/settings", { modelDirs: [dir] })),
};
