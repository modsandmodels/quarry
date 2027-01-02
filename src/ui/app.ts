import type { snapshot } from "../core/server.ts";
import { downloads, hub, hubActions, navDownloads, submitSearch } from "./hub.ts";
import { chooseModels, settings } from "./settings.ts";
import { engineActions, engineDone, engines, news, setActions, welcome } from "./engines.ts";
import { speak, spoken, voice, voiceActions } from "./voice.ts";
import { draw, imageActions, images, results } from "./images.ts";
import { contextOf, DEFAULT_CONTEXT, type MetricName, type Model, type OptionSpec } from "../core/types.ts";
import { language, t } from "../core/i18n.ts";

type State = ReturnType<typeof snapshot>;
type Bridge = { pick(kind: "file" | "folder"): Promise<string | null>; reveal(name: string): Promise<void> };
export const bridge = (window as unknown as { quarry?: Bridge }).quarry;

export let state: State | null = null;
let view = "models";
let online = false;
let logs: string[] = [];

export const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
export const esc = (v: unknown) => String(v ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
export const n = (v: number, digits = 0) => v.toLocaleString(language(), { minimumFractionDigits: digits, maximumFractionDigits: digits });
export const gib = (mib: number) => n(mib / 1024, 1);

/** Replace a part of the page only when it changed, and never under the user's cursor. */
const drawn = new WeakMap<Element, string>(); // by element: a new page starts empty
export function put(id: string, html: string) {
  const el = $(id);
  if (drawn.get(el) === html) return;
  const active = document.activeElement;
  if (active && active !== document.body && el.contains(active) && /INPUT|SELECT|TEXTAREA/.test(active.tagName)) return;
  const focus = active instanceof HTMLElement && el.contains(active) ? active.dataset.key : undefined;
  drawn.set(el, html);
  el.innerHTML = html;
  if (focus) el.querySelector<HTMLElement>(`[data-key="${CSS.escape(focus)}"]`)?.focus();
}

let toastTimer = 0;
export function toast(text: string) {
  $("toast").textContent = text;
  $("toast").classList.add("on");
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => $("toast").classList.remove("on"), 7000);
}

export async function call(method: string, path: string, body: object = {}): Promise<any> {
  const r = await fetch(path, { method, ...(method === "GET" ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }) });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error?.message ?? (typeof j.error === "string" && j.error ? j.error : t`The engine answered with error ${r.status}`));
  return j;
}

export const button = (act: string, arg: string, text: string, cls = "", extra = "") => `<button type="button" class="${cls}" data-act="${act}" data-arg="${esc(arg)}" data-key="${esc(`${act}:${arg}`)}" ${extra}>${text}</button>`;
const backendOf = (id: string | null) => state!.backends.find((b) => b.id === id);

function stat(label: string, metric: MetricName | null, value: number | null, format: (v: number) => string) {
  const b = backendOf(state!.engine.backend), model = state!.models.find((m) => m.id === state!.engine.model);
  const expert = metric?.startsWith("expert");
  let none = t`Waiting`;
  if (metric && b && !b.metrics.includes(metric)) none = t`Not available`;
  else if (expert && model?.moe === false) none = t`Not a MoE`;
  else if (!metric && state!.system.engine) none = t`Not available`; // measured, but this system does not say
  return `<div><dt>${label}</dt>${value === null ? `<dd class="none">${none}</dd>` : `<dd>${format(value)}</dd>`}</div>`;
}

export const time = (ms: number) => { const s = Math.max(1, Math.round(ms / 1000)); return s < 60 ? `${s} s` : s < 3600 ? `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, "0")} s` : `${Math.floor(s / 3600)} h ${String(Math.floor((s % 3600) / 60)).padStart(2, "0")} min`; };

/** The bar is updated in place so that it glides between one second and the next. */
function loading(name: string, backend?: string) {
  const l = state!.engine.load, p = l?.progress ?? null;
  put("hero", `<div class="row"><div class="grow"><h1>${name}</h1><p class="dim" id="loadPhase"></p></div>${button("unload", "", t`Cancel`)}</div>
    <div class="load" id="loadBar" role="progressbar" aria-label="${t`Loading the model`}" aria-valuemin="0" aria-valuemax="100"><i></i></div>
    <div class="row loadinfo"><strong class="grow" id="loadPercent"></strong><span class="dim" id="loadEta"></span></div>`);
  const phase = { starting: t`Getting ready to load with ${backend}`, weights: t`Loading the weights`, finishing: t`Last steps` }[l?.phase ?? "starting"];
  $("loadPhase").textContent = `${phase}${l?.loadedGiB ? ` · ${n(l.loadedGiB, 1)} GiB` : ""}`;
  $("loadPercent").textContent = p === null ? "" : `${Math.floor(p * 100)}%`;
  $("loadEta").textContent = !l ? "" : l.etaMs !== null ? t`about ${time(l.etaMs)} left` : l.phase === "finishing" ? t`almost ready` : t`${time(l.elapsedMs)} so far · estimating`;
  const bar = $("loadBar");
  bar.classList.toggle("unknown", p === null);
  bar.firstElementChild!.setAttribute("style", p === null ? "" : `width:${(p * 100).toFixed(1)}%`);
  if (p === null) bar.removeAttribute("aria-valuenow"); else bar.setAttribute("aria-valuenow", String(Math.floor(p * 100)));
}

function hero() {
  const s = state!, e = s.engine, m = s.models.find((x) => x.id === e.model), b = backendOf(e.backend);
  const name = esc(m?.name ?? e.model);
  if (e.status === "idle") return put("hero", `<h1>${t`No model loaded`}</h1><p class="dim">${t`Load one below, or choose it in your agent: it loads with the first message.`}</p>`);
  if (e.status === "loading") return loading(name, b?.name);
  if (e.status === "stopping") return put("hero", `<h1>${t`Unloading`}</h1><p class="dim">${t`Freeing the memory of the previous model.`}</p>`);
  if (e.status === "error") return put("hero", `<div class="row"><div class="grow"><h1>${t`${name} is not running`}</h1><p class="bad">${esc(e.error)}</p></div><div class="actions">${button("tab", "activity", t`Open the log`)}${m ? button("load", m.id, t`Try again`, "primary") : ""}</div></div>`);
  const x = s.metrics, busy = e.inFlight > 0;
  const live = x.live?.busy && x.live.decodeTps !== null ? x.live.decodeTps : null;
  put("hero", `<div class="row"><div class="grow"><h1>${name}</h1><p class="dim"><span class="ok">●</span> ${busy ? t`Answering` : t`Ready`}${e.inFlight > 1 ? t` · ${e.inFlight} open requests` : ""} · ${esc(b?.name)}${e.waiting ? t` · ${e.waiting} waiting` : ""}</p>${e.warning ? `<p class="warn">${esc(e.warning)}</p>` : ""}</div>${button("unload", "", t`Unload`)}</div>
  <dl class="stats">
    ${stat("Prompt", "promptTps", x.promptTps, (v) => `${n(v)} <small>tok/s</small>`)}
    ${stat(live === null ? "Decode" : e.inFlight > 1 ? t`Decode, all together` : t`Decode now`, "decodeTps", live ?? x.decodeTps, (v) => `${n(v, v < 20 ? 1 : 0)} <small>tok/s</small>`)}
    ${stat("Expert hit", "expertHit", x.expertHit, (v) => `${n(v * 100, 1)}%`)}
    ${stat(t`Drafts accepted`, "draftAccepted", x.draftAccepted, (v) => `${n(v * 100)}%`)}
    ${stat(t`Engine memory`, null, s.system.engine?.ramMiB ?? s.system.engine?.vramMiB ?? null, (v) => `${gib(v)} <small>GiB ${s.system.engine?.ramMiB == null ? "VRAM" : "RAM"}</small>`)}
  </dl>`);
}

function modelRow(m: Model) {
  const e = state!.engine, b = backendOf(m.backend), current = e.model === m.id && e.status !== "error";
  const sub = m.problem ? `<span class="bad">${esc(m.problem)}</span>` : m.notice && b?.detection.installed ? `<span class="warn" title="${esc(m.notice)}">${esc(m.notice)}</span>` : !b?.detection.installed ? `<span class="warn">${t`${esc(b?.name ?? m.backend)} is not installed`}</span>`
    : `${esc(b.name)} · ${n(m.sizeBytes / 2 ** 30, 1)} GiB${m.kind === "text" ? t` · ${n(contextOf(m) / 1024)}K context` : ""}`;
  return `<div class="row"><div class="grow"><div class="clip">${esc(m.name)}</div><div class="dim small clip">${sub}</div></div><div class="actions">${button("edit", m.id, t`Options`, "quiet")}${current ? `<button disabled>${e.status === "ready" ? t`Loaded` : t`In progress`}</button>` : button("load", m.id, t`Load`, "", m.problem || !b?.detection.installed || m.kind !== "text" ? "disabled" : "")}</div></div>`;
}

function models() {
  const s = state!, text = s.models.filter((m) => m.kind === "text");
  if (!s.models.length) return put("view", `${downloads()}${welcome()}`);
  put("view", `${downloads()}<div class="row"><h2 class="grow">${t`Models`}</h2>${button("addFile", "", t`Add a file`, "quiet")}${button("refresh", "", t`Refresh`, "quiet")}</div><div class="list">${text.map(modelRow).join("")}</div>`);
}

function activity() {
  put("view", `<h2>${t`Engine log`}</h2>${logs.length ? `<pre id="log">${esc(logs.join("\n"))}</pre>` : `<p class="dim">${t`The log appears here when you load a model.`}</p>`}`);
}

/** What the models do, then what they need, then what is going on. Settings stay apart, at the bottom. */
const VIEWS: Record<string, [string, () => void]> = { models: [t`Models`, models], images: [t`Images`, images], voice: [t`Voice`, voice], hub: [t`Get models`, hub], backends: [t`Engines`, engines], activity: [t`Activity`, activity], settings: [t`Settings`, settings] };

function meters() {
  const { ram, gpus } = state!.system;
  const meter = (label: string, used: number | null, total: number) => used === null ? `<div class="meter"><div title="${t`The system does not say how much is in use.`}"><span>${label}</span><span>${gib(total)} GiB</span></div></div>` : `<div class="meter"><div><span>${label}</span><span>${gib(used)} / ${gib(total)} GiB</span></div><div class="bar ${used / total > 0.9 ? "high" : ""}"><i style="width:${Math.min(100, (used / total) * 100).toFixed(0)}%"></i></div></div>`;
  put("meters", gpus.map((g, i) => meter(gpus.length > 1 ? `VRAM ${i + 1}` : "VRAM", g.usedMiB, g.totalMiB)).join("") + (ram.totalMiB ? meter("RAM", ram.usedMiB, ram.totalMiB) : ""));
}

function render() {
  if (!state) return;
  const tabs = (keep: (page: string) => boolean) => Object.entries(VIEWS).filter(([k]) => keep(k)).map(([k, [name]]) => button("tab", k, k === "backends" && state!.backends.some((b) => b.update && b.installed) ? `${name}<span class="dot" title="${t`Updates available`}"></span>` : name, "", k === view ? 'aria-current="page"' : "")).join("");
  put("tabs", tabs((k) => k !== "settings")); put("navEnd", tabs((k) => k === "settings"));
  put("notices", [...(online ? [] : [t`Quarry is not answering. Trying again shortly.`]), ...state.notices].map((x) => `<div class="notice">${esc(x)}</div>`).join(""));
  navDownloads();
  news();
  meters();
  $("hero").hidden = !["models", "activity"].includes(view);
  hero();
  results();
  spoken();
  engineDone();
  $("view").dataset.page = view;
  VIEWS[view]![1]();
}

async function refreshLogs() {
  if (view !== "activity") return;
  const el = document.getElementById("log"), bottom = !el || el.scrollHeight - el.scrollTop - el.clientHeight < 40;
  const next = (await call("GET", "/api/logs")).lines as string[];
  if (next.join("\n") === logs.join("\n")) return;
  logs = next;
  render();
  if (bottom) document.getElementById("log")?.scrollTo(0, 1e9);
}

function askPath(kind: "file" | "folder", title: string): Promise<string | null> {
  if (bridge) return bridge.pick(kind);
  return new Promise((resolve) => {
    const d = $<HTMLDialogElement>("dialog");
    d.innerHTML = `<form method="dialog"><h1>${esc(title)}</h1><label style="margin:16px 0">${t`Full path`}<input name="path" required></label><button class="primary" value="ok">${t`Continue`}</button> <button value="" formnovalidate>${t`Cancel`}</button></form>`;
    d.onclose = () => resolve(d.returnValue === "ok" ? new FormData(d.querySelector("form")!).get("path") as string : null);
    d.returnValue = "";
    d.showModal();
  });
}

function field(o: OptionSpec, m: Model) {
  const value = m.options[o.key];
  const a = `name="${esc(o.key)}"`, official = m.architecture ? o.official?.[m.architecture] : undefined;
  const input = o.type === "select" ? `<select ${a}>${o.choices!.map((c) => `<option ${c === value ? "selected" : ""} value="${esc(c)}">${esc(c)}${official && c !== "auto" && !official.includes(c) ? ` <span class="unofficial">Not officially supported!</span>` : ""}</option>`).join("")}</select>`
    : o.type === "switch" ? `<input type="checkbox" ${a} ${value ? "checked" : ""}>`
    : o.type === "number" ? `<input type="number" step="any" ${a} value="${esc(value)}" ${o.min === undefined ? "" : `min="${esc(o.min)}"`} ${o.max === undefined ? "" : `max="${esc(o.max)}"`} required>`
    : `<input ${a} value="${esc(value)}" spellcheck="false">`;
  if (o.key === "context") {
    const max = m.contextLength, auto = Math.min(max ?? DEFAULT_CONTEXT, DEFAULT_CONTEXT);
    return `<label>${esc(o.label)}<input type="number" ${a} value="${esc(value)}" min="0" max="${esc(o.max)}" step="1" required><span class="dim small">${t`Tokens. 0 = automatic (${n(auto / 1024)}K)${max ? t`, at most ${n(max / 1024)}K` : ""}.`}</span>
      <span class="chips">${[0, 32, 64, 128, 256, 512, 1024].filter((k) => !max || k * 1024 <= max).map((k) => button("context", String(k * 1024), k ? `${k}K` : "Auto")).join("")}</span></label>`;
  }
  return `<label class="${o.key === "extraArgs" ? "wide" : ""}">${esc(o.label)}${input}${o.help ? `<span class="dim small">${esc(o.help)}</span>` : ""}</label>`;
}

function edit(id: string) {
  const m = state!.models.find((x) => x.id === id);
  if (!m) return;
  const d = $<HTMLDialogElement>("dialog"), b = backendOf(m.backend);
  // Some models work with one CFG only, or answer one request at a time: nothing to choose there.
  const options = (b?.options ?? []).filter((o) => o.key !== "cfg" || m.sizes?.cfg == null).filter((o) => o.key !== "parallel" || !m.single), basic = options.filter((o) => o.basic);
  const choices = state!.backends, shown = options;
  d.onclose = null;
  d.innerHTML = `<form><h1>${esc(m.name)}</h1><p class="dim small" style="overflow-wrap:anywhere">${esc(m.path)}${m.license ? `<br>${t`Licence: ${esc(m.license)}`}` : ""}</p>${m.notice ? `<p class="warn small">${esc(m.notice)}</p>` : ""}${basic.length ? `<div class="form">${basic.map((o) => field(o, m)).join("")}</div>` : ""}
  <details><summary>${t`Advanced`}</summary><div class="form"><label>${t`Name`}<input name=":name" value="${esc(m.name)}" required></label><label>${t`Engine`}<select name=":backend">${choices.map((c) => `<option value="${esc(c.id)}" ${c.id === m.backend ? "selected" : ""}>${esc(c.name)}</option>`).join("")}</select></label>${options.filter((o) => !o.basic).map((o) => field(o, m)).join("")}</div></details>
  <p class="bad" id="formError" role="alert"></p><div class="row"><button class="primary">${t`Save`}</button><button type="button" data-act="close">${t`Cancel`}</button><span class="grow"></span>${button("remove", m.id, t`Remove from the list`, "quiet")}</div><p class="dim small" style="margin-top:12px">${t`Changes apply from the next load. The model file is never touched.`}</p></form>`;
  const form = d.querySelector("form")!;
  // The browser cannot point at a wrong value inside a closed section.
  form.addEventListener("invalid", () => { form.querySelector("details")!.open = true; }, true);
  form.onsubmit = async (ev) => {
    ev.preventDefault();
    const data = new FormData(form), backend = data.get(":backend") as string, options: Record<string, unknown> = {};
    if (backend === m.backend) for (const o of shown) options[o.key] = o.type === "switch" ? data.has(o.key) : o.type === "number" ? Number(data.get(o.key)) : data.get(o.key);
    try { apply(await call("PATCH", `/api/models/${encodeURIComponent(id)}`, { name: data.get(":name"), backend, options })); d.close(); if (backend !== m.backend) { edit(id); d.querySelector("details")!.open = true; } }
    catch (e) { $("formError").textContent = (e as Error).message; }
  };
  if (!d.open) d.showModal();
}

/** Go to a page. */
export function go(page: string) { (document.activeElement as HTMLElement | null)?.blur(); view = page; render(); }

export function apply(s: State) {
  // Every text is written once, in the page's language; and a page left open belongs to the version that wrote it.
  if (s.language !== document.documentElement.lang || (state && s.version !== state.version)) return location.reload();
  state = s; render();
}

export async function addFolder(): Promise<boolean> {
  const p = await askPath("folder", t`Choose a folder for the models`);
  if (p) apply(await call("PATCH", "/api/settings", { modelDirs: [...new Set([...state!.settings.modelDirs, p])] }));
  return p !== null;
}

const ACTIONS: Record<string, (arg: string) => unknown> = {
  tab: (v) => { go(v); void refreshLogs(); },
  load: (id) => call("POST", "/api/load", { model: id }),
  unload: async () => {
    const busy = state!.engine.status === "ready" && state!.engine.inFlight > 0;
    if (busy && !confirm(t`The model is answering. Stop it and unload it?`)) return;
    await call("POST", "/api/unload", { force: busy });
  },
  refresh: async () => apply(await call("POST", "/api/refresh")),
  ...imageActions, ...voiceActions, ...hubActions, ...engineActions, ...setActions, agents: chooseModels,
  edit, voiceOptions: () => edit(document.querySelector<HTMLSelectElement>("#speak [name=model]")?.value ?? state!.models.find((m) => m.kind === "speech")!.id), editImage: () => edit(document.querySelector<HTMLSelectElement>("#draw [name=model]")!.value),
  context: (v) => { document.querySelector<HTMLInputElement>("#dialog [name=context]")!.value = v; },
  close: () => $<HTMLDialogElement>("dialog").close(),
  remove: async (id) => { await call("DELETE", `/api/models/${encodeURIComponent(id)}`).then(apply); $<HTMLDialogElement>("dialog").close(); },
  addFile: async () => { const p = await askPath("file", t`Add a model`); if (!p) return;
    const { id } = await call("POST", "/api/models", { path: p });
    apply(await call("GET", "/api/state"));
    // An image model still needs its other files.
    const kind = state!.models.find((m) => m.id === id)?.kind;
    if (kind === "speech") go("voice");
    if (kind === "image") { view = "images"; render(); edit(id); $("dialog").querySelector("details")!.open = true; }
  },
  addDir: addFolder,
  removeDir: async (d) => apply(await call("PATCH", "/api/settings", { modelDirs: state!.settings.modelDirs.filter((x) => x !== d) })),
  locate: async (id) => { const p = await askPath("folder", t`Where is ${backendOf(id)?.name}?`); if (p) { apply(await call("PATCH", "/api/settings", { backends: { [id]: p } })); $<HTMLDialogElement>("dialog").close(); } },
};

document.addEventListener("click", async (ev) => {
  const el = (ev.target as Element).closest<HTMLButtonElement>("[data-act]");
  if (!el) return;
  try { await ACTIONS[el.dataset.act!]!(el.dataset.arg ?? ""); } catch (e) { toast((e as Error).message); }
});
document.addEventListener("change", async (ev) => {
  const el = ev.target as HTMLInputElement, key = el.dataset?.set, agent = el.dataset?.agent;
  if (!key && !agent) return;
  try { apply(await call("PATCH", "/api/settings", agent ? { agents: { [agent]: { on: el.checked } } } : { [key!]: el.type === "checkbox" ? el.checked : key === "language" || key === "cores" ? el.value : Number(el.value) })); }
  catch (e) { toast((e as Error).message); drawn.delete($("view")); el.blur(); apply(await call("GET", "/api/state")); }
});
document.addEventListener("submit", async (ev) => {
  const form = ev.target as HTMLFormElement;
  if (form.id === "hub") { ev.preventDefault(); return submitSearch(); }
  if (form.id !== "draw" && form.id !== "speak") return;
  ev.preventDefault();
  try { await (form.id === "speak" ? speak() : draw(form)); } catch (e) { toast((e as Error).message); }
});

document.querySelector("nav")!.ariaLabel = t`Sections`;
$("viewer").ariaLabel = t`Image`;
const events = new EventSource("/api/events");
events.onmessage = (ev) => { online = true; apply(JSON.parse(ev.data)); void refreshLogs().catch(() => {}); };
events.onerror = () => { online = false; render(); };
