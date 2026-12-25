import type { Picture } from "../core/gallery.ts";
import { SIZES } from "./sizes.ts";
import { $, button, call, esc, n, put, state, time, toast, bridge } from "./app.ts";

let items: Picture[] = [], loadedVersion = -1, loading = false;
/** Chosen pictures, by name. */
const chosen = new Set<string>();
let anchor: string | null = null, seenResult = 0, open: string | null = null;
const draft: Record<string, string> = {};

const src = (name: string) => `/api/pictures/${encodeURIComponent(name)}`;
const when = (ms: number) => new Date(ms).toLocaleString("it-IT", { dateStyle: "medium", timeStyle: "short" });

async function reload() {
  if (loading) return;
  loading = true;
  const version = state!.pictures.version;
  try {
    items = (await call("GET", "/api/pictures")).items;
    loadedVersion = version;
    const names = new Set(items.map((p) => p.name));
    for (const c of chosen) if (!names.has(c)) chosen.delete(c);
    if (open && !names.has(open)) close();
  } catch (e) { loadedVersion = version; toast((e as Error).message); }
  loading = false;
  images();
}

export function images() {
  const list = state!.models.filter((m) => m.kind === "image"), d = state!.drawing;
  put("view", `<h2>Immagini</h2><form id="draw"><div class="form"><label>Modello<select name="model">${list.map((m) => `<option value="${esc(m.id)}">${esc(m.name)}</option>`).join("")}</select></label>
  <label>Formato<select name="size">${SIZES.map(([g, list]) => `<optgroup label="${g}">${list.map(([s, r]) => `<option value="${s}">${s.replace("x", " × ")} <span class="dim">&nbsp;${r}</span></option>`).join("")}</optgroup>`).join("")}</select></label><label class="wide">Descrizione<textarea name="prompt" rows="4" required></textarea></label></div>
  <div class="row"><button class="primary" id="drawButton" data-key="draw">Genera</button>${button("editImage", "", "Opzioni", "quiet")}<span class="dim small">Il modello di testo viene scaricato e torna al messaggio successivo.</span></div></form>
  <div id="drawing" hidden><div class="row"><span class="grow" id="drawPhase"></span>${button("cancelDraw", "", "Annulla")}</div><div class="load" id="drawBar" role="progressbar" aria-label="Generazione dell'immagine" aria-valuemin="0" aria-valuemax="100"><i></i></div><div class="row loadinfo"><strong class="grow" id="drawPercent"></strong><span class="dim" id="drawEta"></span></div></div>
  <div class="row" id="galleryBar"></div><div class="gallery" id="gallery"></div>`);
  const form = document.getElementById("draw") as HTMLFormElement | null;
  if (!form) return;
  if (!form.dataset.filled) {
    form.dataset.filled = "yes";
    for (const el of form.querySelectorAll<HTMLSelectElement | HTMLTextAreaElement>("[name]")) {
      if (draft[el.name] !== undefined) el.value = draft[el.name]!;
      if (el instanceof HTMLSelectElement && el.selectedIndex < 0) el.selectedIndex = 0; // that model is gone
      el.oninput = () => { draft[el.name] = el.value; };
    }
  }
  $<HTMLButtonElement>("drawButton").disabled = d !== null;
  $("drawing").hidden = d === null;
  if (d) {
    const phase = { loading: "Carico il motore", preparing: "Preparo il modello", sampling: `Disegno · passo ${d.step ?? 0} di ${d.steps}`, finishing: "Rifinisco e salvo" }[d.phase];
    $("drawPhase").textContent = d.cancelling ? "Annullo alla fine del passo in corso" : phase;
    $("drawPercent").textContent = d.progress === null ? "" : `${Math.floor(d.progress * 100)}%`;
    $("drawEta").textContent = d.etaMs !== null ? `circa ${time(d.etaMs)} rimanenti` : d.phase === "finishing" ? "quasi pronta" : `${time(d.elapsedMs)} trascorsi · stima dalla prossima immagine`;
    const bar = $("drawBar");
    bar.classList.toggle("unknown", d.progress === null);
    bar.firstElementChild!.setAttribute("style", d.progress === null ? "" : `width:${(d.progress * 100).toFixed(1)}%`);
    if (d.progress === null) bar.removeAttribute("aria-valuenow"); else bar.setAttribute("aria-valuenow", String(Math.floor(d.progress * 100)));
  }
  if (state!.pictures.version !== loadedVersion) void reload();
  gallery();
}

/** Tell the user how the last picture went, on whatever page they are. */
export function results() {
  const r = state!.drawn;
  if (!r || r.id === seenResult) return;
  const first = seenResult === 0 && !state!.drawing && r.names.length > 0; // made before this window opened
  seenResult = r.id;
  if (r.error) toast(r.error); else if (r.names.length && !first) toast("Immagine pronta, salvata nella galleria.");
}

function gallery() {
  const bin = state!.pictures.trash;
  put("galleryBar", items.length ? `<h2 class="grow">Galleria <span class="dim">${items.length}</span></h2>${chosen.size ? `<span class="dim">${chosen.size} ${chosen.size === 1 ? "selezionata" : "selezionate"}</span>${button("pickNone", "", "Deseleziona", "quiet")}${button("deletePictures", "", bin ? "Sposta nel cestino" : "Elimina")}` : ""}${chosen.size < items.length ? button("pickAll", "", "Seleziona tutte", "quiet") : ""}` : `<p class="dim">Le immagini che generi restano qui, salvate in ${esc(state!.pictures.dir)}.</p>`);
  const el = $("gallery"), old = new Map([...el.children].map((c) => [(c as HTMLElement).dataset.name!, c as HTMLElement]));
  const next = items.map((p) => old.get(p.name) ?? tile(p));
  if (next.length !== el.children.length || next.some((c, i) => c !== el.children[i])) el.replaceChildren(...next); // tiles are kept: nothing is decoded twice
  for (const c of next) {
    const on = chosen.has(c.dataset.name!);
    c.classList.toggle("on", on);
    c.querySelector("input")!.checked = on;
  }
  el.classList.toggle("picking", chosen.size > 0);
}

function tile(p: Picture): HTMLElement {
  const d = document.createElement("div"), title = p.info.prompt ?? p.name;
  d.className = "tile";
  d.dataset.name = p.name;
  d.innerHTML = `<button type="button" title="${esc(title)}" aria-label="Apri: ${esc(title)}"><img src="${esc(src(p.name))}" alt="" loading="lazy" decoding="async"></button><input type="checkbox" aria-label="Seleziona: ${esc(title)}">`;
  d.querySelector("button")!.onclick = (ev) => { if (ev.shiftKey || ev.ctrlKey || ev.metaKey) pick(p.name, ev.shiftKey); else show(p.name); };
  d.querySelector("input")!.onclick = (ev) => pick(p.name, ev.shiftKey);
  return d;
}

function pick(name: string, range: boolean) {
  const at = items.findIndex((p) => p.name === name), from = items.findIndex((p) => p.name === anchor);
  if (range && from >= 0) for (const p of items.slice(Math.min(at, from), Math.max(at, from) + 1)) chosen.add(p.name);
  else if (chosen.has(name)) chosen.delete(name); else chosen.add(name);
  anchor = name;
  gallery();
}

async function remove(names: string[]): Promise<boolean> {
  const one = names.length === 1, what = one ? "questa immagine" : `${names.length} immagini`;
  if (!confirm(state!.pictures.trash ? `Spostare ${what} nel cestino?` : `Eliminare ${what}? Non si può annullare.`)) return false;
  try { await call("POST", "/api/pictures/delete", { names }); } finally { await reload(); }
  return true;
}

const viewer = () => $<HTMLDialogElement>("viewer");
function close() { open = null; viewer().close(); }
function show(name: string) {
  const at = items.findIndex((p) => p.name === name), p = items[at];
  if (!p) return close();
  open = name;
  const v = viewer(), i = p.info;
  const facts = [i.model_name, i.width && i.height ? `${i.width}×${i.height}` : "", i.steps ? `${i.steps} passi` : "", i.seed !== undefined ? `seed ${i.seed}` : "", i.elapsed_s ? `${n(i.elapsed_s, 1)} s` : "", when(p.created)].filter(Boolean).map(esc).join(" · ");
  v.innerHTML = `<div class="stage"><img src="${esc(src(name))}" alt="${esc(i.prompt ?? name)}" title="Clic per la grandezza reale"></div>
  <div class="caption"><p class="prompt">${esc(i.prompt ?? name)}</p><p class="dim small">${facts}</p>
  <div class="row">${button("step", "-1", "Precedente", "", at === 0 ? "disabled" : "")}${button("step", "1", "Successiva", "", at === items.length - 1 ? "disabled" : "")}<span class="dim small grow">${at + 1} di ${items.length}</span>${i.prompt ? button("reuse", "", "Riusa descrizione", "quiet") : ""}${bridge ? button("reveal", "", "Mostra nella cartella", "quiet") : `<a class="button" href="${esc(src(name))}" download="${esc(name)}">Salva copia</a>`}${button("deleteOpen", "", "Elimina", "quiet")}${button("closeViewer", "", "Chiudi", "primary")}</div></div>`;
  const stage = v.querySelector<HTMLElement>(".stage")!;
  stage.onclick = () => stage.classList.toggle("full");
  if (!v.open) { v.onclose = () => { open = null; v.replaceChildren(); }; v.showModal(); }
}
const step = (by: number) => { const p = items[items.findIndex((x) => x.name === open) + by]; if (p) show(p.name); };
async function removeOpen() {
  const at = items.findIndex((p) => p.name === open), next = items[at + 1] ?? items[at - 1];
  if (open && await remove([open]) && next) show(next.name);
}

export const imageActions: Record<string, (arg: string) => unknown> = {
  cancelDraw: () => call("POST", "/api/draw/cancel"),
  pickAll: () => { for (const p of items) chosen.add(p.name); gallery(); },
  pickNone: () => { chosen.clear(); gallery(); },
  deletePictures: () => remove([...chosen]),
  step: (by) => step(Number(by)),
  closeViewer: close,
  deleteOpen: removeOpen,
  reveal: () => bridge!.reveal(open!),
  reuse: () => {
    const i = items.find((p) => p.name === open)!.info, form = $<HTMLFormElement>("draw");
    const set = (name: string, value: string) => { const el = form.elements.namedItem(name) as HTMLSelectElement | HTMLTextAreaElement, before = el.value; el.value = value; if (el.value !== value) el.value = before; draft[name] = el.value; };
    set("prompt", i.prompt ?? ""); set("size", `${i.width}x${i.height}`); set("model", i.model ?? "");
    close();
    form.querySelector("textarea")!.focus();
  },
};

export async function draw(form: HTMLFormElement) {
  await call("POST", "/api/draw", Object.fromEntries(new FormData(form)));
}

document.addEventListener("keydown", (ev) => {
  if (viewer().open) {
    const act = { ArrowLeft: () => step(-1), ArrowRight: () => step(1), Delete: () => void removeOpen().catch((e) => toast(e.message)) }[ev.key];
    if (act) { ev.preventDefault(); act(); }
    return;
  }
  const t = ev.target as HTMLElement;
  if (!document.getElementById("gallery") || $<HTMLDialogElement>("dialog").open || (/INPUT|SELECT|TEXTAREA/.test(t.tagName) && (t as HTMLInputElement).type !== "checkbox")) return;
  if (ev.key === "Escape" && chosen.size) imageActions.pickNone!("");
  else if (ev.key === "Delete" && chosen.size) void remove([...chosen]).catch((e) => toast(e.message));
  else if (ev.key === "a" && (ev.ctrlKey || ev.metaKey) && items.length) { ev.preventDefault(); imageActions.pickAll!(""); }
});
