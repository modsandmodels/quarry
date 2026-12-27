import type { snapshot } from "../core/server.ts";
import { downloads, hub, hubActions, navDownloads, submitSearch } from "./hub.ts";
import { chooseModels, settings } from "./settings.ts";
import { speak, spoken, voice, voiceActions } from "./voice.ts";
import { draw, imageActions, images, results } from "./images.ts";
import { contextOf, DEFAULT_CONTEXT, type MetricName, type Model, type OptionSpec } from "../core/types.ts";

type State = ReturnType<typeof snapshot>;
type Bridge = { pick(kind: "file" | "folder"): Promise<string | null>; reveal(name: string): Promise<void> };
export const bridge = (window as unknown as { quarry?: Bridge }).quarry;

export let state: State | null = null;
let view = "models";
let online = false;
let logs: string[] = [];

export const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
export const esc = (v: unknown) => String(v ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
export const n = (v: number, digits = 0) => v.toLocaleString("it-IT", { minimumFractionDigits: digits, maximumFractionDigits: digits });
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
  if (!r.ok) throw new Error(j.error?.message ?? (typeof j.error === "string" && j.error ? j.error : `Errore ${r.status} dal motore`));
  return j;
}

export const button = (act: string, arg: string, text: string, cls = "", extra = "") => `<button type="button" class="${cls}" data-act="${act}" data-arg="${esc(arg)}" data-key="${esc(`${act}:${arg}`)}" ${extra}>${text}</button>`;
const backendOf = (id: string | null) => state!.backends.find((b) => b.id === id);

function stat(label: string, metric: MetricName | null, value: number | null, format: (v: number) => string) {
  const b = backendOf(state!.engine.backend), model = state!.models.find((m) => m.id === state!.engine.model);
  const expert = metric?.startsWith("expert");
  let none = "In attesa";
  if (metric && b && !b.metrics.includes(metric)) none = "Non disponibile";
  else if (expert && model?.moe === false) none = "Non è un MoE";
  else if (!metric && state!.system.engine) none = "Non disponibile"; // measured, but this system does not say
  return `<div><dt>${label}</dt>${value === null ? `<dd class="none">${none}</dd>` : `<dd>${format(value)}</dd>`}</div>`;
}

export const time = (ms: number) => { const s = Math.max(1, Math.round(ms / 1000)); return s < 60 ? `${s} s` : s < 3600 ? `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, "0")} s` : `${Math.floor(s / 3600)} h ${String(Math.floor((s % 3600) / 60)).padStart(2, "0")} min`; };

/** The bar is updated in place so that it glides between one second and the next. */
function loading(name: string, backend?: string) {
  const l = state!.engine.load, p = l?.progress ?? null;
  put("hero", `<div class="row"><div class="grow"><h1>${name}</h1><p class="dim" id="loadPhase"></p></div>${button("unload", "", "Annulla")}</div>
    <div class="load" id="loadBar" role="progressbar" aria-label="Caricamento del modello" aria-valuemin="0" aria-valuemax="100"><i></i></div>
    <div class="row loadinfo"><strong class="grow" id="loadPercent"></strong><span class="dim" id="loadEta"></span></div>`);
  const phase = { starting: `Preparo il caricamento con ${backend}`, weights: "Carico i pesi", finishing: "Ultimi passaggi" }[l?.phase ?? "starting"];
  $("loadPhase").textContent = `${phase}${l?.loadedGiB ? ` · ${n(l.loadedGiB, 1)} GiB` : ""}`;
  $("loadPercent").textContent = p === null ? "" : `${Math.floor(p * 100)}%`;
  $("loadEta").textContent = !l ? "" : l.etaMs !== null ? `circa ${time(l.etaMs)} rimanenti` : l.phase === "finishing" ? "quasi pronto" : `${time(l.elapsedMs)} trascorsi · stima in corso`;
  const bar = $("loadBar");
  bar.classList.toggle("unknown", p === null);
  bar.firstElementChild!.setAttribute("style", p === null ? "" : `width:${(p * 100).toFixed(1)}%`);
  if (p === null) bar.removeAttribute("aria-valuenow"); else bar.setAttribute("aria-valuenow", String(Math.floor(p * 100)));
}

function hero() {
  const s = state!, e = s.engine, m = s.models.find((x) => x.id === e.model), b = backendOf(e.backend);
  const name = esc(m?.name ?? e.model);
  if (e.status === "idle") return put("hero", `<h1>Nessun modello caricato</h1><p class="dim">Caricane uno qui sotto, oppure sceglilo nel tuo agente: si carica al primo messaggio.</p>`);
  if (e.status === "loading") return loading(name, b?.name);
  if (e.status === "stopping") return put("hero", `<h1>Scaricamento in corso</h1><p class="dim">Libero la memoria del modello precedente.</p>`);
  if (e.status === "error") return put("hero", `<div class="row"><div class="grow"><h1>${name} non è attivo</h1><p class="bad">${esc(e.error)}</p></div><div class="actions">${button("tab", "activity", "Vedi il log")}${m ? button("load", m.id, "Riprova", "primary") : ""}</div></div>`);
  const x = s.metrics, busy = e.inFlight > 0;
  const live = x.live?.busy && x.live.decodeTps !== null ? x.live.decodeTps : null;
  put("hero", `<div class="row"><div class="grow"><h1>${name}</h1><p class="dim"><span class="ok">●</span> ${busy ? "Sta rispondendo" : "Pronto"}${e.inFlight > 1 ? ` · ${e.inFlight} richieste aperte` : ""} · ${esc(b?.name)}${e.waiting ? ` · ${e.waiting} in attesa` : ""}</p>${e.warning ? `<p class="warn">${esc(e.warning)}</p>` : ""}</div>${button("unload", "", "Scarica")}</div>
  <dl class="stats">
    ${stat("Prompt", "promptTps", x.promptTps, (v) => `${n(v)} <small>tok/s</small>`)}
    ${stat(live === null ? "Decode" : e.inFlight > 1 ? "Decode, tutte insieme" : "Decode ora", "decodeTps", live ?? x.decodeTps, (v) => `${n(v, v < 20 ? 1 : 0)} <small>tok/s</small>`)}
    ${stat("Expert hit", "expertHit", x.expertHit, (v) => `${n(v * 100, 1)}%`)}
    ${stat("Draft accettati", "draftAccepted", x.draftAccepted, (v) => `${n(v * 100)}%`)}
    ${stat("Memoria del motore", null, s.system.engine?.ramMiB ?? s.system.engine?.vramMiB ?? null, (v) => `${gib(v)} <small>GiB ${s.system.engine?.ramMiB == null ? "VRAM" : "RAM"}</small>`)}
  </dl>`);
}

function modelRow(m: Model) {
  const e = state!.engine, b = backendOf(m.backend), current = e.model === m.id && e.status !== "error";
  const sub = m.problem ? `<span class="bad">${esc(m.problem)}</span>` : !b?.detection.installed ? `<span class="warn">${esc(b?.name ?? m.backend)} non è installato</span>`
    : `${esc(b.name)} · ${n(m.sizeBytes / 2 ** 30, 1)} GiB${m.kind === "text" ? ` · ${n(contextOf(m) / 1024)}K contesto` : ""}`;
  return `<div class="row"><div class="grow"><div class="clip">${esc(m.name)}</div><div class="dim small clip">${sub}</div></div><div class="actions">${button("edit", m.id, "Opzioni", "quiet")}${
    current ? `<button disabled>${e.status === "ready" ? "Caricato" : "In corso"}</button>` : button("load", m.id, "Carica", "", m.problem || !b?.detection.installed || m.kind !== "text" ? "disabled" : "")}</div></div>`;
}

function models() {
  const s = state!, text = s.models.filter((m) => m.kind === "text");
  if (!s.models.length) return put("view", `<div class="empty"><h2>Aggiungi i tuoi modelli</h2><p class="dim">Scegli una cartella: Quarry trova da solo i file .gguf e .basalt, senza spostarli.</p><p style="margin-top:16px">${button("addDir", "", "Scegli una cartella", "primary")} ${button("tab", "hub", "Scarica un modello")} ${button("addFile", "", "Aggiungi un file", "quiet")}</p></div>`);
  put("view", `${downloads()}<div class="row"><h2 class="grow">Modelli</h2>${button("addFile", "", "Aggiungi un file", "quiet")}${button("refresh", "", "Aggiorna", "quiet")}</div><div class="list">${text.map(modelRow).join("")}</div>`);
}

function activity() {
  put("view", `<h2>Log del motore</h2>${logs.length ? `<pre id="log">${esc(logs.join("\n"))}</pre>` : `<p class="dim">Il log appare qui quando carichi un modello.</p>`}`);
}

function backends() {
  put("view", `<h2>Backend</h2><p class="dim">Installa solo quelli che ti servono. Puoi aggiungerne altri con un file JSON, senza aggiornare Quarry.</p><div class="list">${state!.backends.map((b) => {
    const d = b.detection;
    return `<div class="row"><div class="grow"><div>${esc(b.name)}</div><div class="dim small">${esc(b.description)}</div><div class="small ${d.installed ? "ok" : "warn"}">${d.installed ? `Installato${d.version ? ` · ${esc(d.version)}` : ""}` : esc(d.hint ?? "Non installato")}</div></div><div class="actions">${b.homepage ? `<a class="button" href="${esc(b.homepage)}" target="_blank" rel="noreferrer">Sito</a>` : ""}${button("locate", b.id, d.installed ? "Cambia cartella" : "Indica cartella")}</div></div>`;
  }).join("")}</div>`);
}

const VIEWS: Record<string, [string, () => void]> = { models: ["Modelli", models], hub: ["Scarica modelli", hub], images: ["Immagini", images], voice: ["Voce", voice], activity: ["Attività", activity], backends: ["Backend", backends], settings: ["Impostazioni", settings] };

function meters() {
  const { ram, gpus } = state!.system;
  const meter = (label: string, used: number, total: number) => `<div class="meter"><div><span>${label}</span><span>${gib(used)} / ${gib(total)} GiB</span></div><div class="bar ${used / total > 0.9 ? "high" : ""}"><i style="width:${Math.min(100, (used / total) * 100).toFixed(0)}%"></i></div></div>`;
  put("meters", gpus.map((g, i) => meter(gpus.length > 1 ? `VRAM ${i + 1}` : "VRAM", g.usedMiB, g.totalMiB)).join("") + (ram.totalMiB ? meter("RAM", ram.usedMiB, ram.totalMiB) : ""));
}

function render() {
  if (!state) return;
  const has = (page: string) => (page !== "images" && page !== "voice") || state!.models.some((m) => m.kind === (page === "voice" ? "speech" : "image"));
  if (!has(view)) view = "models";
  put("tabs", Object.entries(VIEWS).filter(([k]) => has(k)).map(([k, [t]]) => button("tab", k, t, "", k === view ? 'aria-current="page"' : "")).join(""));
  put("notices", [...(online ? [] : ["Quarry non risponde. Riprovo tra poco."]), ...state.notices].map((x) => `<div class="notice">${esc(x)}</div>`).join(""));
  navDownloads();
  meters();
  $("hero").hidden = !["models", "activity"].includes(view);
  hero();
  results();
  spoken();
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
    d.innerHTML = `<form method="dialog"><h1>${esc(title)}</h1><label style="margin:16px 0">Percorso completo<input name="path" required></label><button class="primary" value="ok">Continua</button> <button value="" formnovalidate>Annulla</button></form>`;
    d.onclose = () => resolve(d.returnValue === "ok" ? new FormData(d.querySelector("form")!).get("path") as string : null);
    d.returnValue = "";
    d.showModal();
  });
}

function field(o: OptionSpec, m: Model) {
  const value = m.options[o.key];
  const a = `name="${esc(o.key)}"`;
  const input = o.type === "select" ? `<select ${a}>${o.choices!.map((c) => `<option ${c === value ? "selected" : ""}>${esc(c)}</option>`).join("")}</select>`
    : o.type === "switch" ? `<input type="checkbox" ${a} ${value ? "checked" : ""}>`
    : o.type === "number" ? `<input type="number" step="any" ${a} value="${esc(value)}" ${o.min === undefined ? "" : `min="${o.min}"`} ${o.max === undefined ? "" : `max="${o.max}"`} required>`
    : `<input ${a} value="${esc(value)}" spellcheck="false">`;
  if (o.key === "context") {
    const max = m.contextLength, auto = Math.min(max ?? DEFAULT_CONTEXT, DEFAULT_CONTEXT);
    return `<label>${esc(o.label)}<input type="number" ${a} value="${esc(value)}" min="0" max="${o.max}" step="1" required><span class="dim small">Token. 0 = automatico (${n(auto / 1024)}K)${max ? `, massimo ${n(max / 1024)}K` : ""}.</span>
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
  d.innerHTML = `<form><h1>${esc(m.name)}</h1><p class="dim small" style="overflow-wrap:anywhere">${esc(m.path)}</p>${basic.length ? `<div class="form">${basic.map((o) => field(o, m)).join("")}</div>` : ""}
  <details><summary>Avanzate</summary><div class="form"><label>Nome<input name=":name" value="${esc(m.name)}" required></label><label>Backend<select name=":backend">${choices.map((c) => `<option value="${esc(c.id)}" ${c.id === m.backend ? "selected" : ""}>${esc(c.name)}</option>`).join("")}</select></label>${options.filter((o) => !o.basic).map((o) => field(o, m)).join("")}</div></details>
  <p class="bad" id="formError" role="alert"></p><div class="row"><button class="primary">Salva</button><button type="button" data-act="close">Annulla</button><span class="grow"></span>${button("remove", m.id, "Togli dall'elenco", "quiet")}</div><p class="dim small" style="margin-top:12px">Le modifiche valgono dal prossimo caricamento. Il file del modello non viene toccato.</p></form>`;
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

export function apply(s: State) { state = s; render(); }

export async function addFolder(): Promise<boolean> {
  const p = await askPath("folder", "Scegli una cartella per i modelli");
  if (p) apply(await call("PATCH", "/api/settings", { modelDirs: [...new Set([...state!.settings.modelDirs, p])] }));
  return p !== null;
}

const ACTIONS: Record<string, (arg: string) => unknown> = {
  tab: (v) => { go(v); void refreshLogs(); },
  load: (id) => call("POST", "/api/load", { model: id }),
  unload: async () => {
    const busy = state!.engine.status === "ready" && state!.engine.inFlight > 0;
    if (busy && !confirm("Il modello sta rispondendo. Vuoi interromperlo e scaricarlo?")) return;
    await call("POST", "/api/unload", { force: busy });
  },
  refresh: async () => apply(await call("POST", "/api/refresh")),
  ...imageActions, ...voiceActions, ...hubActions, agents: chooseModels,
  edit, voiceOptions: () => edit(document.querySelector<HTMLSelectElement>("#speak [name=model]")?.value ?? state!.models.find((m) => m.kind === "speech")!.id), editImage: () => edit(document.querySelector<HTMLSelectElement>("#draw [name=model]")!.value),
  context: (v) => { document.querySelector<HTMLInputElement>("#dialog [name=context]")!.value = v; },
  close: () => $<HTMLDialogElement>("dialog").close(),
  remove: async (id) => { await call("DELETE", `/api/models/${encodeURIComponent(id)}`).then(apply); $<HTMLDialogElement>("dialog").close(); },
  addFile: async () => { const p = await askPath("file", "Aggiungi un modello"); if (!p) return;
    const { id } = await call("POST", "/api/models", { path: p });
    apply(await call("GET", "/api/state"));
    // An image model still needs its other files.
    const kind = state!.models.find((m) => m.id === id)?.kind;
    if (kind === "speech") go("voice");
    if (kind === "image") { view = "images"; render(); edit(id); $("dialog").querySelector("details")!.open = true; }
  },
  addDir: addFolder,
  removeDir: async (d) => apply(await call("PATCH", "/api/settings", { modelDirs: state!.settings.modelDirs.filter((x) => x !== d) })),
  locate: async (id) => { const p = await askPath("folder", `Dove si trova ${backendOf(id)?.name}?`); if (p) apply(await call("PATCH", "/api/settings", { backends: { [id]: p } })); },
};

document.addEventListener("click", async (ev) => {
  const el = (ev.target as Element).closest<HTMLButtonElement>("[data-act]");
  if (!el) return;
  try { await ACTIONS[el.dataset.act!]!(el.dataset.arg ?? ""); } catch (e) { toast((e as Error).message); }
});
document.addEventListener("change", async (ev) => {
  const el = ev.target as HTMLInputElement, key = el.dataset?.set, agent = el.dataset?.agent;
  if (!key && !agent) return;
  try { apply(await call("PATCH", "/api/settings", agent ? { agents: { [agent]: { on: el.checked } } } : { [key!]: el.type === "checkbox" ? el.checked : Number(el.value) })); }
  catch (e) { toast((e as Error).message); drawn.delete($("view")); el.blur(); apply(await call("GET", "/api/state")); }
});
document.addEventListener("submit", async (ev) => {
  const form = ev.target as HTMLFormElement;
  if (form.id === "hub") { ev.preventDefault(); return submitSearch(); }
  if (form.id !== "draw" && form.id !== "speak") return;
  ev.preventDefault();
  try { await (form.id === "speak" ? speak() : draw(form)); } catch (e) { toast((e as Error).message); }
});

const events = new EventSource("/api/events");
events.onmessage = (ev) => { online = true; apply(JSON.parse(ev.data)); void refreshLogs().catch(() => {}); };
events.onerror = () => { online = false; render(); };
