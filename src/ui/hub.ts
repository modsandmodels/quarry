import type { HubRepo, HubResult } from "../core/hub.ts";
import type { Download } from "../core/downloads.ts";
import { $, addFolder, button, call, esc, gib, n, put, state, time, toast } from "./app.ts";

let format = "", text = "", results: HubResult[] | null = null, next: string | null = null, busy = false, failed = "", asked = 0;
const big = (v: number) => (v >= 1e6 ? `${n(v / 1e6, 1)} mln` : v >= 1e3 ? `${n(v / 1e3)} mila` : n(v));
const size = (bytes: number) => (bytes < 2 ** 30 ? `${n(bytes / 2 ** 20)} MiB` : `${n(bytes / 2 ** 30, 1)} GiB`);
/** The formats and who runs them. */
const FORMATS = [["basalt", "Basalt", "basalt"], ["gguf", "GGUF", "llama.cpp"]] as const;
const installed = (backend: string) => state!.backends.some((b) => b.id === backend && b.detection.installed);

async function search(more = false) {
  const mine = ++asked;
  busy = true; failed = "";
  if (!more) { results = null; next = null; }
  hub();
  try {
    const r = await call("GET", `/api/hub/search?${new URLSearchParams({ q: text, format, ...(more && next ? { cursor: next } : {}) })}`);
    if (mine !== asked) return; // a newer search is on its way
    const known = new Set((results ?? []).map((x) => x.id));
    results = [...(results ?? []), ...r.items.filter((x: HubResult) => !known.has(x.id))];
    next = r.next;
  } catch (e) { if (mine === asked) failed = (e as Error).message; }
  if (mine === asked) { busy = false; hub(); }
}

function downloadRow(d: Download) {
  const p = d.totalBytes ? d.doneBytes / d.totalBytes : 0;
  const sub = { queued: "In coda", downloading: `${d.rate ? `${n(d.rate / 1e6, d.rate < 1e7 ? 1 : 0)} MB/s · circa ${time(d.etaMs!)} rimanenti` : "Avvio del download"}`, verifying: "Controllo dei dati già scaricati", paused: "In pausa", error: d.error ?? "Errore", done: "Pronto: è nell'elenco dei modelli" }[d.status];
  return `<div class="row"><div class="grow"><div class="clip">${esc(d.name)}</div><div class="small ${d.status === "error" ? "bad" : d.status === "done" ? "ok" : "dim"}">${d.status === "done" ? "" : `${n(Math.floor(p * 100))}% di ${size(d.totalBytes)} · `}${esc(sub)}</div>${d.status === "done" ? "" : `<div class="bar slim"><i style="width:${(p * 100).toFixed(1)}%"></i></div>`}</div>
  <div class="actions">${d.status === "paused" || d.status === "error" ? button("downloadResume", d.id, "Riprendi") : d.status === "done" ? "" : button("downloadPause", d.id, "Pausa", "quiet")}${button("downloadCancel", d.id, d.status === "done" ? "Nascondi" : "Annulla", "quiet")}</div></div>`;
}

export function downloads(): string {
  return state!.downloads.length ? `<h2>Download</h2><div class="list">${state!.downloads.map(downloadRow).join("")}</div>` : "";
}

export function hub() {
  if (!document.getElementById("hubResults") && $("view").dataset.page !== "hub") return;
  if (!format) format = FORMATS.find(([, , b]) => installed(b))?.[0] ?? "basalt";
  put("view", `<h2>Scarica modelli</h2><form id="hub" class="row"><input class="grow" name="q" type="search" placeholder="Cerca su Hugging Face" aria-label="Cerca su Hugging Face"><select name="format" aria-label="Formato" style="width:auto">${FORMATS.map(([k, t]) => `<option value="${k}">${t}</option>`).join("")}</select><button class="primary">Cerca</button></form>
  <p class="small" id="hubNote"></p><div id="hubDownloads"></div><div class="list" id="hubResults" style="margin-top:20px"></div><p id="hubMore" style="margin-top:12px"></p>`);
  const form = $<HTMLFormElement>("hub");
  if (!form.dataset.filled) {
    form.dataset.filled = "yes";
    const q = form.elements.namedItem("q") as HTMLInputElement, f = form.elements.namedItem("format") as HTMLSelectElement;
    q.value = text; f.value = format;
    q.oninput = () => { text = q.value; };
    f.onchange = () => { format = f.value; void search(); };
    if (!results && !busy) return void search();
  }
  const [, , backend] = FORMATS.find(([k]) => k === format)!;
  put("hubNote", !installed(backend) ? `<span class="warn">Per usare questi modelli serve ${esc(state!.backends.find((b) => b.id === backend)?.name)}, che non è installato. ${button("tab", "backends", "Vai a Backend", "quiet")}</span>` : "");
  put("hubDownloads", downloads());
  put("hubResults", failed ? `<div class="row"><span class="grow bad">${esc(failed)}</span>${button("hubRetry", "", "Riprova")}</div>` : !results ? `<div class="row dim">Cerco…</div>` : !results.length ? `<div class="row dim">Nessun modello trovato.</div>`
    : results.map((r) => { const [owner, name] = r.id.split("/"); return `<div class="row"><div class="grow"><div class="clip">${esc(name)}</div><div class="dim small clip">${esc(owner)} · ${big(r.downloads)} download · ${big(r.likes)} mi piace${r.updated ? ` · ${new Date(r.updated).toLocaleDateString("it-IT", { dateStyle: "medium" })}` : ""}${r.gated ? " · richiede l'accesso" : ""}</div></div>${button("hubOpen", r.id, "Scegli")}</div>`; }).join(""));
  put("hubMore", results && next ? button("hubNext", "", busy ? "Cerco…" : "Mostra altri", "quiet", busy ? "disabled" : "") : "");
}

function pick(repo: HubRepo) {
  const d = $<HTMLDialogElement>("dialog"), dirs = state!.settings.modelDirs, sys = state!.system;
  const memory = (sys.ram.totalMiB + sys.gpus.reduce((a, g) => a + g.totalMiB, 0)) * 2 ** 20, eye = repo.projectors.find((p) => /[-_.]f16/i.test(p.path)) ?? repo.projectors[0];
  d.onclose = null;
  d.innerHTML = `<form><h1 style="overflow-wrap:anywhere">${esc(repo.id)}</h1><p class="small"><a href="${esc(repo.url)}" target="_blank" rel="noreferrer">Apri la pagina su Hugging Face</a></p>
  ${repo.choices.length ? `<div class="list choices" style="margin:16px 0">${repo.choices.map((c, i) => `<label class="row"><input type="radio" name="choice" value="${i}" required><span class="grow">${esc(c.name)}${memory && c.size > memory ? `<br><span class="warn small">Più grande della tua memoria (${gib(memory / 2 ** 20)} GiB tra RAM e VRAM)</span>` : ""}</span><span class="dim">${size(c.size)}</span></label>`).join("")}</div>
  ${eye ? `<label class="row check"><input type="checkbox" name="eye" checked><span>Scarica anche il file per leggere le immagini (${size(eye.size)})</span></label>` : ""}
  ${dirs.length > 1 ? `<label style="margin:16px 0">Cartella<select name="dir">${dirs.map((x) => `<option>${esc(x)}</option>`).join("")}</select></label>` : `<p class="dim small">Destinazione: ${esc(dirs[0] ?? "da scegliere")}</p>`}` : `<p class="dim" style="margin:16px 0">Qui non ci sono file che Quarry può usare.</p>`}
  <p class="bad" id="formError" role="alert"></p><div class="row">${repo.choices.length ? `<button class="primary">Scarica</button>` : ""}<button type="button" data-act="close">Chiudi</button></div></form>`;
  const form = d.querySelector("form")!;
  form.onsubmit = async (ev) => {
    ev.preventDefault();
    const data = new FormData(form), go = form.querySelector<HTMLButtonElement>("button.primary")!;
    go.disabled = true;
    try {
      if (!state!.settings.modelDirs.length && !(await addFolder())) return;
      await call("POST", "/api/hub/downloads", { repo: repo.id, rev: repo.rev, name: repo.choices[Number(data.get("choice"))]!.name, ...(eye && data.has("eye") ? { projector: eye.path } : {}), ...(data.get("dir") ? { dir: data.get("dir") } : {}) });
      d.close();
      document.querySelector("main")!.scrollTo(0, 0);
    } catch (e) { const el = document.getElementById("formError"); if (el) el.textContent = (e as Error).message; else toast((e as Error).message); }
    finally { go.disabled = false; }
  };
  d.showModal();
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
    const go = form.querySelector<HTMLButtonElement>("button.primary")!;
    go.disabled = true;
    try { const r = await call("POST", "/api/hub/login", { token: new FormData(form).get("token") }); d.close(); toast(`Accesso eseguito come ${r.user}.`); }
    catch (e) { $("formError").textContent = (e as Error).message; go.disabled = false; }
  };
  d.showModal();
}

export function submitSearch() { void search(); }
const act = (id: string, action: string) => call("POST", `/api/hub/downloads/${id}`, { action });
export const hubActions: Record<string, (arg: string) => unknown> = {
  hubRetry: () => search(), hubNext: () => search(true),
  hubOpen: async (id) => pick(await call("GET", `/api/hub/repo?id=${encodeURIComponent(id)}`)),
  hubLogin: login,
  hubLogout: async () => { if (confirm("Uscire da Hugging Face? Il token viene tolto da questo computer.")) await call("POST", "/api/hub/logout"); },
  downloadPause: (id) => act(id, "pause"), downloadResume: (id) => act(id, "resume"),
  downloadCancel: (id) => { const d = state!.downloads.find((x) => x.id === id); return d?.status === "done" || confirm("Annullare il download? La parte già scaricata viene eliminata.") ? act(id, "cancel") : undefined; },
};
