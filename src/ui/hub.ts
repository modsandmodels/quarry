import type { HubChoice, HubRepo, HubResult } from "../core/hub.ts";
import type { Download } from "../core/downloads.ts";
import { $, addFolder, button, call, esc, go, n, put, state, time, toast } from "./app.ts";
import { markdown } from "./markdown.ts";

let format = "", text = "", sort = "downloads", results: HubResult[] | null = null, next: string | null = null, busy = false, failed = "", asked = 0;
/** The model on the right. */
let open: string | null = null, reading = false;
const repos = new Map<string, HubRepo | string>(), readmes = new Map<string, string | null>();
let eye = true, folder = "";
/** Repository whose whole list of versions is on show. */
let whole = "";
const FEW = 6;

const big = (v: number) => (v >= 1e6 ? `${n(v / 1e6, 1)} mln` : v >= 1e4 ? `${n(v / 1e3)} mila` : n(v));
const size = (bytes: number) => (bytes < 2 ** 30 ? `${n(bytes / 2 ** 20)} MiB` : `${n(bytes / 2 ** 30, 1)} GiB`);
const FORMATS = [["basalt", "Basalt", "basalt"], ["gguf", "GGUF", "llama.cpp"]] as const;
const SORTS = [["downloads", "Più scaricati"], ["trendingScore", "Di tendenza"], ["likes", "Più apprezzati"], ["lastModified", "Aggiornati di recente"]] as const;
const backendFor = (f: string) => state!.backends.find((b) => b.id === FORMATS.find(([k]) => k === f)![2]);
const formatOf = (r: HubRepo) => (r.choices[0]?.files[0]?.path.endsWith(".gguf") ? "gguf" : "basalt");
const ago = (iso: string) => {
  const days = Math.round((Date.parse(iso) - Date.now()) / 864e5), f = new Intl.RelativeTimeFormat("it-IT", { numeric: "auto" });
  return Math.abs(days) < 30 ? f.format(days, "day") : Math.abs(days) < 365 ? f.format(Math.round(days / 30), "month") : f.format(Math.round(days / 365), "year");
};
const face = (owner: string) => `<span class="face" aria-hidden="true">${esc(owner[0]!.toUpperCase())}<img src="/api/hub/avatar?name=${encodeURIComponent(owner)}" alt="" loading="lazy"></span>`;
document.addEventListener("error", (ev) => { const t = ev.target; if (t instanceof HTMLImageElement && t.parentElement?.className === "face") t.remove(); }, true);

/** The model on this computer that came from these files, if any. */
const local = (repo: string, c?: HubChoice) => state!.models.find((m) => {
  const p = m.path.replace(/\\/g, "/"), name = repo.split("/")[1]!;
  return c ? c.files.some((f) => p.endsWith(`/${name}/${f.path}`)) : p.includes(`/${name}/`);
});

async function search(more = false) {
  const mine = ++asked;
  busy = true; failed = "";
  if (!more) { results = null; next = null; }
  hub();
  try {
    // An address copied from the site is as good as a name.
    const q = /huggingface\.co\/([\w.-]+\/[\w.-]+)/.exec(text)?.[1] ?? text;
    const r = await call("GET", `/api/hub/search?${new URLSearchParams({ q, format, sort, ...(more && next ? { cursor: next } : {}) })}`);
    if (mine !== asked) return; // a newer search is on its way
    const known = new Set((results ?? []).map((x) => x.id));
    results = [...(results ?? []), ...r.items.filter((x: HubResult) => !known.has(x.id))];
    next = r.next;
    if (!more) { document.getElementById("hubResults")?.scrollTo(0, 0); if (!results.some((x) => x.id === open)) show(results[0]?.id ?? null, false); }
  } catch (e) { if (mine === asked) failed = (e as Error).message; }
  if (mine === asked) { busy = false; hub(); }
}
let typing = 0;
const later = () => { clearTimeout(typing); typing = window.setTimeout(() => void search(), 350); };
export function submitSearch() { clearTimeout(typing); void search(); }

function show(id: string | null, chosen = true) {
  if (id !== open) document.getElementById("hubDetail")?.scrollTo(0, 0);
  open = id;
  if (chosen) reading = true;
  hub();
  if (!id) return;
  if (!repos.has(id)) {
    call("GET", `/api/hub/repo?id=${encodeURIComponent(id)}`).then((r: HubRepo) => {
      repos.set(id, r);
      hub();
      if (!readmes.has(id)) call("GET", `/api/hub/readme?${new URLSearchParams({ id, rev: r.rev })}`).then((x) => readmes.set(id, x.text), () => readmes.set(id, null)).then(hub);
    }, (e) => { repos.set(id, (e as Error).message); hub(); });
  }
}

const progress = (d: Download) => (d.totalBytes ? d.doneBytes / d.totalBytes : 0);
const doing = (d: Download) => ({ queued: "In coda", downloading: d.rate ? `${n(d.rate / 1e6, d.rate < 1e7 ? 1 : 0)} MB/s · circa ${time(d.etaMs!)} rimanenti` : "Avvio del download", verifying: "Controllo dei dati già scaricati", paused: "In pausa", error: d.error ?? "Errore", done: "Pronto" })[d.status];
const controls = (d: Download) => `${d.status === "paused" || d.status === "error" ? button("downloadResume", d.id, "Riprendi") : button("downloadPause", d.id, "Pausa")}${button("downloadCancel", d.id, "Annulla", "quiet")}`;
const bar = (d: Download) => `<div class="bar slim"><i style="width:${(progress(d) * 100).toFixed(1)}%"></i></div>`;

/** Unfinished downloads, on the models page. */
export function downloads(): string {
  const list = state!.downloads.filter((d) => d.status !== "done");
  return list.length ? `<h2>Download</h2><div class="list">${list.map((d) => `<div class="row"><div class="grow"><div class="clip">${esc(d.name)}</div><div class="small ${d.status === "error" ? "bad" : "dim"}">${n(Math.floor(progress(d) * 100))}% di ${size(d.totalBytes)} · ${esc(doing(d))}</div>${bar(d)}</div><div class="actions">${controls(d)}</div></div>`).join("")}</div>` : "";
}
/** The one under way, in the sidebar of every page. */
export function navDownloads() {
  const list = state!.downloads.filter((d) => d.status !== "done"), d = list.find((x) => x.status === "downloading" || x.status === "verifying") ?? list[0];
  put("navDownloads", !d ? "" : `<button type="button" data-act="hubOpen" data-arg="${esc(d.repo)}" data-key="navDownload"><span class="row"><span class="grow clip">${esc(d.name.split("/").at(-1))}</span><span>${n(Math.floor(progress(d) * 100))}%</span></span>${bar(d)}<span class="small dim">${d.status === "error" ? "Download interrotto" : d.status === "paused" ? "In pausa" : d.etaMs ? `circa ${time(d.etaMs)}` : "Download"}${list.length > 1 ? ` · altri ${list.length - 1}` : ""}</span></button>`);
}

const QUANT = /(?:^|[-_.\/])((?:UD-)?(?:IQ\d\w*|Q\d\w*|BF16|FP?16|FP?32|FP8|NVFP4|MXFP\d\w*|STQ[\w.]*|TQ\d\w*|DQ\d\w*))(?=$|[-_.\/])/gi;
/** The short name of a version: its precision when the file says so, else what tells it from the repository. */
const precision = (c: HubChoice) => [...new Set([...c.name.split("/").at(-1)!.matchAll(QUANT)].map((m) => m[1]!.toUpperCase()))].join(" + ");
function label(c: HubChoice, all: HubChoice[]): string {
  const p = precision(c);
  if (p && all.every((o) => o === c || precision(o) !== p)) return p;
  // Two versions of the same precision, or none given: what their names do not share.
  const names = all.map((o) => o.name.split("/").at(-1)!), mine = c.name.split("/").at(-1)!;
  let same = 0;
  while (names.length > 1 && names.every((x) => x[same] !== undefined && x[same] === mine[same])) same++;
  return mine.slice(mine.lastIndexOf("-", same) + 1) || mine;
}

/** How the files alone compare with this computer's memory. */
function fit(bytes: number, disk: boolean): { rank: number; text: string; cls: string; help: string } {
  const s = state!.system, mib = bytes / 2 ** 20, vram = Math.max(0, ...s.gpus.map((g) => g.totalMiB)), ram = s.ram.totalMiB;
  if (!ram) return { rank: 9, text: "", cls: "", help: "" };
  if (mib <= vram * 0.9) return { rank: 0, text: "Sta nella VRAM", cls: "ok", help: "I pesi stanno tutti nella scheda video: è il caso più veloce." };
  if (mib <= vram + ram * 0.6) return { rank: 1, text: "VRAM + RAM", cls: "", help: "I pesi si dividono tra scheda video e RAM." };
  if (mib <= vram + ram * 0.9) return { rank: 2, text: "Memoria quasi piena", cls: "warn", help: "Ci sta solo con quasi tutta la memoria libera." };
  return disk ? { rank: 3, text: "Usa anche il disco", cls: "warn", help: "Non sta in memoria: il motore legge il resto dal disco, più lentamente." } : { rank: 4, text: "Troppo grande", cls: "bad", help: "Non sta nella memoria di questo computer." };
}

function version(r: HubRepo, c: HubChoice, best: HubChoice | undefined, disk: boolean) {
  const d = state!.downloads.find((x) => x.repo === r.id && x.name === c.name && x.status !== "done"), m = d ? undefined : local(r.id, c), f = fit(c.size, disk), i = r.choices.indexOf(c);
  const act = d ? controls(d) : m ? (state!.engine.model === m.id && state!.engine.status !== "error" ? `<span class="ok small">Caricato</span>` : m.problem ? "" : button("hubLoad", m.id, "Carica")) : button("hubGet", String(i), "Scarica", c === best ? "primary" : "");
  return `<div class="version"><div class="grow"><div><strong>${esc(label(c, r.choices))}</strong>${c === best && !m && !d ? ` <span class="tag" title="La versione più grande che sta con margine nella tua memoria">Consigliata</span>` : m ? ` <span class="tag here">Scaricato</span>` : ""}</div>
    <div class="small clip ${d?.status === "error" ? "bad" : "dim"}" title="${esc(c.name)}">${d ? `${n(Math.floor(progress(d) * 100))}% · ${esc(doing(d))}` : `${esc(c.name.split("/").at(-1))}${c.files.length > 1 ? ` · ${c.files.length} file` : ""}`}</div>${d ? bar(d) : ""}</div>
    <div class="fit"><div>${size(c.size)}</div><div class="small ${f.cls || "dim"}" title="${esc(f.help)}">${f.text}</div></div><div class="actions">${act}</div></div>`;
}

function detail() {
  const r = open ? repos.get(open) : undefined;
  if (!open) return put("hubDetail", results && !results.length ? "" : `<p class="dim center">${failed ? "" : "Scegli un modello dall'elenco."}</p>`);
  const [owner, name] = open.split("/") as [string, string];
  put("hubDetail", `<div class="page"><div class="back">${button("hubBack", "", "Torna all'elenco", "quiet")}</div><header class="row top">${face(owner)}<div class="grow"><h1>${esc(name)}</h1><p class="dim">${esc(owner)}</p></div><a class="button" href="https://huggingface.co/${esc(open)}" target="_blank" rel="noreferrer">Hugging Face</a></header>
    <div id="hubFacts"></div><div id="hubNote"></div><div id="hubVersions"></div><div id="hubOptions"></div><div id="hubReadme"></div></div>`);
  if (!r) { put("hubVersions", `<p class="dim">Leggo il repository…</p>`); return; }
  if (typeof r === "string") { put("hubVersions", `<p class="bad">${esc(r)}</p><p class="row">${button("hubReload", "", "Riprova")}${state!.hub.user ? "" : button("hubLogin", "", "Accedi a Hugging Face", "quiet")}</p>`); return; }
  const a = r.about, tags = new Set(a.tags.map((t) => t.toLowerCase())), f = formatOf(r), b = backendFor(f), disk = b?.overflowsToDisk ?? false;
  const fact = (t: string, v: string | null) => (v ? `<div><dt>${t}</dt><dd>${esc(v)}</dd></div>` : "");
  const can = [a.vision || r.projectors.length ? "Legge immagini" : "", tags.has("moe") || tags.has("mixture-of-experts") ? "MoE" : "", tags.has("reasoning") ? "Ragionamento" : "", tags.has("abliterated") || tags.has("uncensored") ? "Senza censura" : "", r.gated ? "Accesso su richiesta" : ""].filter(Boolean);
  put("hubFacts", `${can.length ? `<p class="tags">${can.map((t) => `<span class="tag">${t}</span>`).join("")}</p>` : ""}<dl class="facts">${fact("Download", big(a.downloads))}${fact("Mi piace", big(a.likes))}${fact("Aggiornato", a.updated && ago(a.updated))}${fact("Parametri", a.parameters ? (a.parameters >= 1e9 ? `${n(a.parameters / 1e9, a.parameters < 1e10 ? 1 : 0)} mld` : `${n(a.parameters / 1e6)} mln`) : null)}${fact("Contesto", a.context ? `${n(a.context / 1024)}K` : null)}${fact("Architettura", a.architecture)}${fact("Licenza", a.license)}</dl>`);
  put("hubNote", b && !b.detection.installed && r.choices.length ? `<div class="notice row"><span class="grow">Per usarlo serve ${esc(b.name)}, che non è installato.</span>${button("tab", "backends", "Vai a Backend")}</div>` : "");
  const best = r.choices.findLast((c) => fit(c.size, disk).rank <= 1);
  // Around the best one, plus those already here: the others wait behind a button.
  const at = Math.max(0, Math.min(r.choices.indexOf(best ?? r.choices[0]!) - 3, r.choices.length - FEW));
  const few = whole === r.id || r.choices.length <= FEW + 2 ? r.choices : r.choices.filter((c, i) => (i >= at && i < at + FEW) || local(r.id, c) || state!.downloads.some((d) => d.repo === r.id && d.name === c.name && d.status !== "done"));
  put("hubVersions", r.choices.length ? `<h2>Versioni</h2><div class="list">${few.map((c) => version(r, c, best, disk)).join("")}</div>${few.length < r.choices.length ? `<p>${button("hubAll", r.id, `Mostra tutte le ${r.choices.length} versioni`, "quiet")}</p>` : ""}` : `<p class="dim">Qui non ci sono file che Quarry può usare.</p>`);
  const dirs = state!.settings.modelDirs;
  put("hubOptions", !r.choices.length ? "" : `${r.projectors.length ? `<label class="row check"><input type="checkbox" id="hubEye" ${eye ? "checked" : ""}><span>Scarica anche il file per leggere le immagini (${size(projector(r)!.size)})</span></label>` : ""}${dirs.length > 1 ? `<label class="row check"><span>Salva in</span><select id="hubDir" style="width:auto">${dirs.map((x) => `<option ${x === folder ? "selected" : ""}>${esc(x)}</option>`).join("")}</select></label>` : ""}`);
  const e = document.getElementById("hubEye") as HTMLInputElement | null, dir = document.getElementById("hubDir") as HTMLSelectElement | null;
  if (e) e.onchange = () => { eye = e.checked; };
  if (dir) dir.onchange = () => { folder = dir.value; };
  const readme = readmes.get(open), box = $("hubReadme");
  if (box.dataset.of !== open && readme !== undefined) {
    box.dataset.of = open;
    box.replaceChildren();
    if (readme) { const h = document.createElement("h2"), body = document.createElement("div"); h.textContent = "Descrizione"; body.className = "readme"; body.append(markdown(readme, `https://huggingface.co/${open}/blob/main/`)); box.append(h, body); }
  }
}
const projector = (r: HubRepo) => r.projectors.find((p) => /[-_.]f16/i.test(p.path)) ?? r.projectors[0];

export function hub() {
  if ($("view").dataset.page !== "hub") return;
  if (!format) format = FORMATS.find(([k]) => backendFor(k)?.detection.installed)?.[0] ?? "basalt";
  put("view", `<div class="hub" id="hubPage"><section class="side" aria-label="Ricerca"><form id="hub"><input name="q" type="search" placeholder="Cerca un modello" aria-label="Cerca su Hugging Face" autocomplete="off" spellcheck="false">
    <div class="row"><div class="segments" role="radiogroup" aria-label="Formato">${FORMATS.map(([k, t]) => `<label><input type="radio" name="format" value="${k}"><span>${t}</span></label>`).join("")}</div><select name="sort" aria-label="Ordina">${SORTS.map(([k, t]) => `<option value="${k}">${t}</option>`).join("")}</select></div></form><div id="hubResults" tabindex="-1"></div></section><section id="hubDetail" aria-label="Modello"></section></div>`);
  const form = $<HTMLFormElement>("hub");
  if (!form.dataset.filled) {
    form.dataset.filled = "yes";
    const q = form.elements.namedItem("q") as HTMLInputElement, s = form.elements.namedItem("sort") as HTMLSelectElement;
    q.value = text; s.value = sort;
    for (const f of form.querySelectorAll<HTMLInputElement>("[name=format]")) { f.checked = f.value === format; f.onchange = () => { format = f.value; void search(); }; }
    q.oninput = () => { text = q.value; later(); };
    s.onchange = () => { sort = s.value; void search(); };
    const list = $("hubResults");
    list.onscroll = () => { if (next && !busy && list.scrollHeight - list.scrollTop - list.clientHeight < 300) void search(true); };
    list.onkeydown = (ev) => {
      const by = { ArrowDown: 1, ArrowUp: -1 }[ev.key], all = [...list.querySelectorAll<HTMLButtonElement>(".result")];
      const to = by && all[all.indexOf(document.activeElement as HTMLButtonElement) + by];
      if (to) { ev.preventDefault(); to.focus(); show(to.dataset.arg!, false); }
    };
    if (!results && !busy) return void search();
  }
  $("hubPage").classList.toggle("reading", reading && open !== null);
  put("hubResults", `${failed ? `<p class="bad">${esc(failed)}</p><p>${button("hubRetry", "", "Riprova")}</p>` : !results ? `<p class="dim">Cerco…</p>` : !results.length ? `<p class="dim">Nessun modello trovato. Prova con meno parole o con l'altro formato.</p>` : ""}${(results ?? []).map((r) => {
    const [owner, name] = r.id.split("/") as [string, string];
    return `<button type="button" class="result" data-act="hubOpen" data-arg="${esc(r.id)}" data-key="${esc(r.id)}" ${r.id === open ? 'aria-current="true"' : ""}>${face(owner)}<span class="grow"><span class="clip name" title="${esc(name)}">${esc(name)}</span><span class="clip dim small">${esc(owner)}${r.updated ? ` · ${ago(r.updated)}` : ""}</span><span class="clip dim small">${local(r.id) ? `<span class="ok">Scaricato</span> · ` : ""}${big(r.downloads)} download · ${big(r.likes)} mi piace</span></span></button>`;
  }).join("")}${results && busy ? `<p class="dim">Cerco…</p>` : ""}`);
  detail();
}

/** The token is typed by its owner and goes straight to Hugging Face through Quarry. */
function login() {
  const d = $<HTMLDialogElement>("dialog");
  d.onclose = null;
  d.innerHTML = `<form><h1>Accedi a Hugging Face</h1><p class="dim">Serve solo per i modelli privati o che chiedono di accettare delle condizioni.</p>
  <p style="margin:16px 0"><a class="button" href="https://huggingface.co/settings/tokens/new?tokenType=read" target="_blank" rel="noreferrer">Crea un token di lettura</a></p>
  <label>Token<input name="token" type="password" autocomplete="off" spellcheck="false" placeholder="hf_…" required></label><p class="dim small">Resta su questo computer, in un file leggibile solo da te. Lo annulli quando vuoi dal sito.</p>
  <p class="bad" id="formError" role="alert"></p><div class="row"><button class="primary">Accedi</button><button type="button" data-act="close">Annulla</button></div></form>`;
  const form = d.querySelector("form")!;
  form.onsubmit = async (ev) => {
    ev.preventDefault();
    const send = form.querySelector<HTMLButtonElement>("button.primary")!;
    send.disabled = true;
    try { const r = await call("POST", "/api/hub/login", { token: new FormData(form).get("token") }); d.close(); toast(`Accesso eseguito come ${r.user}.`); reload(); }
    catch (e) { $("formError").textContent = (e as Error).message; send.disabled = false; }
  };
  d.showModal();
}
/** Ask again for the model on show, as after signing in. */
function reload() { if (open && typeof repos.get(open) === "string") { repos.delete(open); show(open, false); } }

async function get(index: number) {
  const r = repos.get(open!) as HubRepo, c = r.choices[index]!, p = eye ? projector(r) : undefined;
  if (!state!.settings.modelDirs.length && !(await addFolder())) return;
  const dirs = state!.settings.modelDirs;
  await call("POST", "/api/hub/downloads", { repo: r.id, rev: r.rev, name: c.name, dir: dirs.includes(folder) ? folder : dirs[0], ...(p ? { projector: p.path } : {}) });
}

const act = (id: string, action: string) => call("POST", `/api/hub/downloads/${id}`, { action });
export const hubActions: Record<string, (arg: string) => unknown> = {
  hubRetry: () => search(), hubReload: reload, hubLogin: login, hubGet: (i) => get(Number(i)),
  hubOpen: (id) => { go("hub"); show(id); }, hubAll: (id) => { whole = id; hub(); }, hubBack: () => { reading = false; hub(); },
  hubLoad: (id) => { go("models"); return call("POST", "/api/load", { model: id }); },
  hubLogout: async () => { if (confirm("Uscire da Hugging Face? Il token viene tolto da questo computer.")) await call("POST", "/api/hub/logout"); },
  downloadPause: (id) => act(id, "pause"), downloadResume: (id) => act(id, "resume"),
  downloadCancel: (id) => (confirm("Annullare il download? La parte già scaricata viene eliminata.") ? act(id, "cancel") : undefined),
};
