import type { Picture } from "../core/gallery.ts";
import { grouped, listed, type ModelSizes, pixels, ratio, sides, sizeProblem } from "../core/sizes.ts";
import type { Estimate } from "../core/draw.ts";
import type { Model } from "../core/types.ts";
import { $, apply, button, call, esc, n, put, state, time, toast, bridge } from "./app.ts";

let items: Picture[] = [], loadedVersion = -1, loading = false;
/** Chosen pictures, by name. */
const chosen = new Set<string>();
let anchor: string | null = null, seenResult = 0, open: string | null = null;
const draft: Record<string, string> = {};
/** The size picked for each model since the window opened; Quarry keeps it for the next time. */
const picked: Record<string, string> = {};
/** A folder for the next picture only. */
let once: string | null = null;

/** Versions of the same picture, newest first; the gallery shows one tile for each series. */
let series = new Map<string, Picture[]>(), tops: Picture[] = [];
/** The edit started from the open picture, and what came out of it. */
let fast = false, editing: number | null = null, ready: string | null = null, editError = "", change = "";

const rootOf = (p: Picture) => p.info.original ?? p.name;
const versionsOf = (name: string): Picture[] => { const p = items.find((x) => x.name === name); return p ? series.get(rootOf(p))! : []; };
const src = (name: string) => `/api/pictures/${encodeURIComponent(name)}`;
const when = (ms: number) => new Date(ms).toLocaleString("it-IT", { dateStyle: "medium", timeStyle: "short" });

async function reload() {
  if (loading) return;
  loading = true;
  const version = state!.pictures.version;
  try {
    items = (await call("GET", "/api/pictures")).items;
    loadedVersion = version;
    series = new Map();
    for (const p of items) series.set(rootOf(p), [...(series.get(rootOf(p)) ?? []), p]);
    tops = [...series.values()].map((l) => l[0]!);
    for (const c of [...chosen]) { const top = versionsOf(c)[0]?.name; if (top !== c) { chosen.delete(c); if (top) chosen.add(top); } } // it has a newer version
    const names = new Set(items.map((p) => p.name));
    for (const c of chosen) if (!names.has(c)) chosen.delete(c);
    if (open && !names.has(open)) close(); else if (open && !turn()) show(open);
  } catch (e) { loadedVersion = version; toast((e as Error).message); }
  loading = false;
  images();
}

export function images() {
  const list = state!.models.filter((m) => m.kind === "image"), d = state!.drawing;
  put("view", `<h2>Immagini</h2><form id="draw"><div class="form"><label>Modello<select name="model">${list.map((m) => `<option value="${esc(m.id)}">${esc(m.name)}</option>`).join("")}</select></label>
  <label>Formato<select name="size"></select></label><label class="wide"><span id="promptLabel">Descrizione</span><textarea name="prompt" rows="4" required></textarea></label></div>
  <div class="row"><button class="primary" id="drawButton" data-key="draw">Genera</button>${button("sizes", "", "Formati", "quiet")}${button("editImage", "", "Opzioni", "quiet")}<span class="grow"></span><span class="dim" id="expected" role="status"></span></div>
  <div class="row folder"><span class="dim small clip" id="folder"></span>${button("folder", "", "Cambia", "quiet")}</div><p class="dim small">Il modello di testo viene scaricato e torna al messaggio successivo.</p></form>
  <div id="drawing" hidden><div class="row"><span class="grow" id="drawPhase"></span>${button("cancelDraw", "", "Annulla")}</div><div class="load" id="drawBar" role="progressbar" aria-label="Generazione dell'immagine" aria-valuemin="0" aria-valuemax="100"><i></i></div><div class="row loadinfo"><strong class="grow" id="drawPercent"></strong><span class="dim" id="drawEta"></span></div></div>
  <div class="row" id="galleryBar"></div><div class="gallery" id="gallery"></div>`);
  const form = document.getElementById("draw") as HTMLFormElement | null;
  if (!form) return;
  if (!form.dataset.filled) {
    form.dataset.filled = "yes";
    for (const el of form.querySelectorAll<HTMLSelectElement | HTMLTextAreaElement>("[name]")) {
      if (draft[el.name] !== undefined) el.value = draft[el.name]!;
      if (el instanceof HTMLSelectElement && el.selectedIndex < 0) el.selectedIndex = 0; // that model is gone
      el.oninput = () => { draft[el.name] = el.value; if (el.name === "model") fillSizes(form); if (el.name === "size") remember(form); void expect(form); };
    }
  }
  fillSizes(form);
  void expect(form);
  $("folder").textContent = once ? `Solo la prossima immagine va in ${once}` : `Salvo in ${state!.pictures.dir}`;
  $("folder").title = once ?? state!.pictures.dir;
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
  editStatus();
}

const chosenModel = (form: HTMLFormElement): Model | undefined => state!.models.find((m) => m.id === (form.elements.namedItem("model") as HTMLSelectElement).value);
const written = (s: string) => s.replace("x", " × ");

function remember(form: HTMLFormElement) {
  const id = chosenModel(form)?.id, size = (form.elements.namedItem("size") as HTMLSelectElement).value;
  if (!id || !size || picked[id] === size) return;
  picked[id] = size;
  void call("PATCH", `/api/models/${encodeURIComponent(id)}`, { size }).catch((e) => toast((e as Error).message));
}

/** The sizes of the chosen model, on the one last picked for it, or the closest to it that the model still shows. */
function fillSizes(form: HTMLFormElement) {
  $("promptLabel").textContent = chosenModel(form)?.sizes?.framed ? "Descrizione, in inglese: questo modello capisce male l'italiano" : "Descrizione";
  const el = form.elements.namedItem("size") as HTMLSelectElement, m = chosenModel(form), shown = m?.sizes?.shown ?? [], key = [m?.id, ...shown].join();
  if (el.dataset.of === key || el.matches(":open")) return;
  el.dataset.of = key;
  el.innerHTML = grouped(shown).map(([g, list]) => `<optgroup label="${g}">${list.map((s) => `<option value="${s}">${written(s)} <span class="dim">&nbsp;${ratio(s)}</span></option>`).join("")}</optgroup>`).join("");
  const want = picked[m?.id ?? ""] ?? m?.sizes?.last ?? "1024x1024", [w, h] = sides(want), far = (s: string) => Math.abs(Math.log(pixels(s) / pixels(want))) + 3 * Math.abs(Math.log(sides(s)[0] / sides(s)[1] / (w / h)));
  if (shown.length) el.value = shown.includes(want) ? want : shown.reduce((a, b) => (far(b) < far(a) ? b : a));
}

let asked = "";
/** How long the picture would take, before starting it. */
async function expect(form: HTMLFormElement) {
  const m = chosenModel(form), size = (form.elements.namedItem("size") as HTMLSelectElement).value, e = state!.engine, out = $("expected");
  out.hidden = state!.drawing !== null;
  const key = [m?.id, size, m?.options.steps, m?.options.cfg, e.status, e.model, state!.drawn?.id, form.isConnected].join("|");
  if (!m || !size || state!.drawing || (key === asked && out.textContent)) return;
  asked = key;
  const r: Estimate | null = await call("GET", `/api/draw/estimate?${new URLSearchParams({ model: m.id, size })}`).catch(() => null);
  if (asked !== key) return; // something else was picked meanwhile
  const el = document.getElementById("expected");
  if (el) el.textContent = !r ? "" : r.etaMs === null ? "Durata: la saprò dopo la prima immagine" : `Circa ${time(r.etaMs)}${r.exact ? "" : ", stimati da altri formati"}${r.cold ? ", avvio compreso" : ""}`;
}

/** Where new files go: from now on, or just the next ones. */
export interface Where { title: string; next: string; note: string; key: "pictures" | "sounds"; now: { dir: string; usual: string }; once(): string | null; set(v: string | null): void }
const pictures = (): Where => ({ title: "Dove salvare le immagini", next: "Solo la prossima immagine", note: "Accanto a ogni immagine resta un piccolo file con descrizione e impostazioni. La galleria mostra anche le immagini delle altre cartelle.", key: "pictures", now: state!.pictures, once: () => once, set: (v) => { once = v; images(); } });
export function chooseFolder(w: Where) {
  const d = $<HTMLDialogElement>("dialog"), p = w.now, once = w.once();
  d.onclose = null;
  d.innerHTML = `<form><h1>${w.title}</h1><label style="margin:16px 0 0">Cartella<input name="dir" value="${esc(once ?? p.dir)}" spellcheck="false"></label>${bridge ? `<p>${button("", "", "Sfoglia")}</p>` : ""}
  <div class="choices"><label class="row"><input type="radio" name="when" value="once" ${once ? "checked" : ""}>${w.next}</label><label class="row"><input type="radio" name="when" value="always" ${once ? "" : "checked"}>Da ora in poi</label></div>
  <p class="dim small">${w.note}</p>
  <p class="bad" id="formError" role="alert"></p><div class="row"><button class="primary">Salva</button><button type="button" data-act="close">Annulla</button><span class="grow"></span>${once || p.dir !== p.usual ? `<button type="button" class="quiet" id="usual">Torna alla solita</button>` : ""}</div></form>`;
  const form = d.querySelector("form")!, input = form.querySelector<HTMLInputElement>("[name=dir]")!, browse = form.querySelector<HTMLButtonElement>("[data-act='']");
  if (browse) { delete browse.dataset.act; browse.onclick = async () => { const f = await bridge!.pick("folder"); if (f) input.value = f; }; }
  const save = async (dir: string | null) => {
    try {
      if (dir !== null && new FormData(form).get("when") === "once") { await call("GET", `/api/folder?${new URLSearchParams({ path: dir })}`); w.set(dir); d.close(); return; }
      apply(await call("PATCH", "/api/settings", { [w.key]: { dir } }));
      w.set(null); d.close();
    } catch (e) { $("formError").textContent = (e as Error).message; }
  };
  form.onsubmit = (ev) => { ev.preventDefault(); void save(input.value.trim()); };
  const usual = document.getElementById("usual");
  if (usual) usual.onclick = () => void save(null);
  d.showModal();
}

const origin = (s: ModelSizes) => (s.known ? `Riconosciuto come ${esc(s.known)}. I formati segnati come consigliati vengono da <a href="${esc(s.source)}" target="_blank" rel="noreferrer">chi lo produce</a>.`
  : s.source ? "I formati segnati come consigliati vengono da quello che il file dichiara." : "Non so quali formati preferisca questo modello: qui trovi quelli più comuni.");

/** Which sizes a model shows, and the ones added by hand. */
function chooseSizes() {
  const m = chosenModel($<HTMLFormElement>("draw")), s = m?.sizes, d = $<HTMLDialogElement>("dialog");
  if (!m || !s) return;
  const rows = new Set(listed(s)), on = new Set(s.shown), common = new Set(listed({ ...s, added: [] }));
  d.onclose = null;
  d.innerHTML = `<form><h1>Formati di ${esc(m.name)}</h1><p class="dim small">${origin(s)}</p><div id="sizeRows"></div>
  <div class="row custom"><input id="sizeW" type="number" min="64" max="4096" step="${s.step}" placeholder="Larghezza" aria-label="Larghezza"><span>×</span><input id="sizeH" type="number" min="64" max="4096" step="${s.step}" placeholder="Altezza" aria-label="Altezza"><button type="button" id="sizeAdd">Aggiungi</button><span class="dim small">Multipli di ${s.step}, fino a 4096.</span></div>
  <p class="bad" id="formError" role="alert"></p><div class="row"><button class="primary">Salva</button><button type="button" data-act="close">Annulla</button><span class="grow"></span><button type="button" class="quiet" id="sizeReset">Ripristina</button></div></form>`;
  const form = d.querySelector("form")!, w = $<HTMLInputElement>("sizeW"), h = $<HTMLInputElement>("sizeH"), error = (text: string) => { $("formError").textContent = text; };
  form.noValidate = true; // the message says more than the browser's
  const paint = () => {
    $("sizeRows").innerHTML = grouped([...rows]).map(([g, list]) => `<fieldset><legend>${g}</legend><div class="sizes">${list.map((x) => `<div class="row"><label class="row grow"><input type="checkbox" value="${x}" ${on.has(x) ? "checked" : ""}><span>${written(x)} <span class="dim small">${ratio(x)}${(s.known || s.source) && s.native.includes(x) ? " · consigliato" : ""}</span></span></label>${common.has(x) ? "" : `<button type="button" class="quiet" data-drop="${x}" aria-label="Elimina ${written(x)}">Elimina</button>`}</div>`).join("")}</div></fieldset>`).join("");
  };
  paint();
  form.onchange = (ev) => { const t = ev.target as HTMLInputElement; if (t.type === "checkbox") { if (t.checked) on.add(t.value); else on.delete(t.value); error(""); } };
  form.onclick = (ev) => { const x = (ev.target as HTMLElement).dataset.drop; if (x) { rows.delete(x); on.delete(x); paint(); } };
  const add = () => {
    const x = `${Number(w.value)}x${Number(h.value)}`, why = !w.value || !h.value ? "Scrivi larghezza e altezza." : sizeProblem(x, s.step);
    if (why) return error(why);
    rows.add(x); on.add(x); error(""); w.value = h.value = ""; paint(); w.focus();
    form.querySelector(`input[value="${x}"]`)?.scrollIntoView({ block: "nearest" });
  };
  $("sizeAdd").onclick = add;
  for (const el of [w, h]) el.onkeydown = (ev) => { if (ev.key === "Enter") { ev.preventDefault(); add(); } };
  $("sizeReset").onclick = () => { on.clear(); for (const x of s.native) on.add(x); for (const x of rows) if (!common.has(x)) rows.delete(x); paint(); error(""); };
  form.onsubmit = async (ev) => {
    ev.preventDefault();
    if (w.value || h.value) return add(); // typed but not yet added
    if (!on.size) return error("Lascia almeno un formato.");
    try { apply(await call("PATCH", `/api/models/${encodeURIComponent(m.id)}`, { sizes: { added: [...on].filter((x) => !s.native.includes(x)), hidden: s.native.filter((x) => !on.has(x)) } })); d.close(); }
    catch (e) { error((e as Error).message); }
  };
  if (!d.open) d.showModal();
}

/** Tell the user how the last picture went, on whatever page they are. */
export function results() {
  const r = state!.drawn;
  if (!r || r.id === seenResult) return;
  const first = seenResult === 0 && !state!.drawing && r.names.length > 0; // made before this window opened
  seenResult = r.id;
  if (r.id === editing) {
    editing = null;
    if (viewer().open) { if (r.error) { editError = r.error; editStatus(); } else if (r.names[0]) { change = ""; ready = r.names[0]; turn(); if (r.note) toast(r.note); } return; }
  }
  if (r.error) toast(r.error); else if (r.note) toast(r.note); else if (r.names.length && !first) toast("Immagine pronta, salvata nella galleria.");
}

/** Every version with what was asked, newest first. */
function history(list: Picture[], now: string | null): string {
  return `<ol class="history" reversed>${list.map((p, i) => {
    const from = list.findIndex((x) => x.name === p.info.edited_from), text = p.info.edited_from ? p.info.prompt ?? p.name : "Originale";
    return `<li><button type="button" data-version="${esc(p.name)}" title="${esc(p.info.prompt ?? p.name)}" ${p.name === now ? `aria-current="true"` : ""}><b>${list.length - i}</b><span class="clip">${esc(text)}</span>${from > i + 1 ? `<small>dalla ${list.length - from}</small>` : ""}</button></li>`;
  }).join("")}</ol>`;
}
const openVersions = (el: HTMLElement) => { for (const b of el.querySelectorAll<HTMLButtonElement>("[data-version]")) b.onclick = () => show(b.dataset.version!); };

function gallery() {
  const bin = state!.pictures.trash, own = editors().length ? button("importPicture", "", "Modifica un'altra immagine", "quiet") : "";
  put("galleryBar", tops.length ? `<h2 class="grow">Galleria <span class="dim">${tops.length}</span></h2>${chosen.size ? `<span class="dim">${chosen.size} ${chosen.size === 1 ? "selezionata" : "selezionate"}</span>${button("pickNone", "", "Deseleziona", "quiet")}${button("deletePictures", "", bin ? "Sposta nel cestino" : "Elimina")}` : own}${chosen.size < tops.length ? button("pickAll", "", "Seleziona tutte", "quiet") : ""}` : `<p class="dim grow">Le immagini che generi restano qui.</p>${own}`);
  const el = $("gallery"), old = new Map([...el.children].map((c) => [(c as HTMLElement).dataset.name!, c as HTMLElement]));
  const next = tops.map((p) => old.get(p.name) ?? tile(p));
  if (next.length !== el.children.length || next.some((c, i) => c !== el.children[i])) el.replaceChildren(...next); // tiles are kept: nothing is decoded twice
  for (const c of next) {
    const on = chosen.has(c.dataset.name!), list = versionsOf(c.dataset.name!), box = c.querySelector("details")!, key = list.map((p) => p.name).join("|");
    c.classList.toggle("on", on);
    c.querySelector("input")!.checked = on;
    box.hidden = list.length < 2;
    if (box.dataset.of !== key) { box.dataset.of = key; box.innerHTML = `<summary>${list.length} versioni</summary>${history(list, null)}`; openVersions(box); }
  }
  el.classList.toggle("picking", chosen.size > 0);
}

function tile(p: Picture): HTMLElement {
  const d = document.createElement("div"), title = p.info.prompt ?? p.name;
  d.className = "tile";
  d.dataset.name = p.name;
  d.innerHTML = `<button type="button" class="picture" title="${esc(title)}" aria-label="Apri: ${esc(title)}"><img src="${esc(src(p.name))}" alt="" loading="lazy" decoding="async"></button><input type="checkbox" aria-label="Seleziona: ${esc(title)}"><details hidden></details>`;
  d.querySelector("button")!.onclick = (ev) => { if (ev.shiftKey || ev.ctrlKey || ev.metaKey) pick(p.name, ev.shiftKey); else show(p.name); };
  d.querySelector("input")!.onclick = (ev) => pick(p.name, ev.shiftKey);
  return d;
}

function pick(name: string, range: boolean) {
  const at = tops.findIndex((p) => p.name === name), from = tops.findIndex((p) => p.name === anchor);
  if (range && from >= 0) for (const p of tops.slice(Math.min(at, from), Math.max(at, from) + 1)) chosen.add(p.name);
  else if (chosen.has(name)) chosen.delete(name); else chosen.add(name);
  anchor = name;
  gallery();
}

async function remove(names: string[]): Promise<boolean> {
  const whole = new Set(names.map((x) => versionsOf(x)[0]?.name)).size, what = names.length === 1 ? "questa immagine" : whole === names.length ? `${whole} immagini` : `${whole === 1 ? "questa immagine" : `${whole} immagini`} con tutte le versioni (${names.length} file)`;
  if (!confirm(state!.pictures.trash ? `Spostare ${what} nel cestino?` : `Eliminare ${what}? Non si può annullare.`)) return false;
  try { await call("POST", "/api/pictures/delete", { names }); } finally { await reload(); }
  return true;
}

const editors = () => state!.models.filter((m) => m.sizes?.edit && !m.problem);
function editModel(form: HTMLFormElement): Model {
  const able = editors(), id = (form.elements.namedItem("model") as HTMLSelectElement | null)?.value;
  return able.find((m) => m.id === id) ?? able[0]!;
}

let priced = "", price = "";
/** Under the open picture: how long an edit takes, how far the one under way is, or why it failed. */
function editStatus() {
  const form = document.getElementById("editForm") as HTMLFormElement | null, out = document.getElementById("editStatus"), d = state!.drawing;
  if (!form || !out || !open) return;
  const m = editModel(form), input = form.elements.namedItem("change") as HTMLInputElement, mine = d !== null && d.from !== null;
  input.placeholder = m.sizes!.framed ? "Cosa cambiare? In inglese, per esempio: make it night" : "Cosa cambiare?";
  form.querySelector<HTMLElement>("button.primary")!.hidden = mine;
  form.querySelector<HTMLButtonElement>("button.primary")!.disabled = d !== null;
  form.querySelector<HTMLElement>("[data-act=cancelDraw]")!.hidden = !mine;
  input.disabled = mine;
  const quick = form.elements.namedItem("fast") as HTMLInputElement, hurry = fast && !$("fast").hidden;
  quick.disabled = mine;
  out.className = `small ${editError ? "bad" : "dim"}`;
  if (editError) { out.textContent = editError; return; }
  if (d) { out.textContent = !mine ? "Sto già generando un'altra immagine." : d.cancelling ? "Annullo…" : `Modifica in corso${d.progress === null ? "" : ` · ${Math.floor(d.progress * 100)}%`}${d.etaMs !== null ? ` · circa ${time(d.etaMs)} rimanenti` : ` · ${time(d.elapsedMs)} trascorsi`}`; return; }
  const e = state!.engine, key = [m.id, open, hurry, m.options.steps, e.status, e.model, state!.drawn?.id].join("|");
  if (key === priced) { out.textContent = price; return; }
  priced = key; price = "";
  void call("GET", `/api/draw/estimate?${new URLSearchParams({ model: m.id, edit: open, fast: String(hurry) })}`).catch(() => null).then((r: Estimate | null) => {
    if (priced !== key) return;
    price = !r ? "" : `${r.etaMs === null ? "Durata: la saprò dopo la prima modifica" : `Circa ${time(r.etaMs)}${r.exact ? "" : ", stimati da altri formati"}${r.cold ? ", avvio compreso" : ""}`} · ${written(r.size)} · l'originale resta`;
    editStatus();
  });
}

/** Go to the version just made, as soon as the gallery knows it. */
function turn(): boolean {
  if (!ready || !items.some((p) => p.name === ready)) return false;
  const name = ready;
  ready = null;
  if (!viewer().open) return false;
  show(name);
  return true;
}

/** A picture from outside: any format the browser reads becomes a PNG in the gallery. */
function importPicture() {
  const pick = document.createElement("input");
  pick.type = "file"; pick.accept = "image/*";
  pick.onchange = async () => {
    const file = pick.files?.[0];
    if (!file) return;
    try {
      const image = await createImageBitmap(file).catch(() => { throw new Error("Non riesco a leggere questa immagine."); }), k = Math.min(1, 4096 / Math.max(image.width, image.height)), canvas = document.createElement("canvas");
      canvas.width = Math.round(image.width * k); canvas.height = Math.round(image.height * k);
      const c = canvas.getContext("2d")!;
      c.imageSmoothingQuality = "high";
      c.drawImage(image, 0, 0, canvas.width, canvas.height);
      const png = await new Promise<Blob>((ok, no) => canvas.toBlob((b) => (b ? ok(b) : no(new Error("Non riesco a convertire questa immagine."))), "image/png"));
      const r = await fetch(`/api/pictures?${new URLSearchParams({ name: file.name })}`, { method: "POST", headers: { "content-type": "image/png" }, body: png }), j = await r.json();
      if (!r.ok) throw new Error(j.error?.message ?? "Importazione non riuscita.");
      await reload();
      show(j.name);
    } catch (e) { toast((e as Error).message); }
  };
  pick.click();
}

const viewer = () => $<HTMLDialogElement>("viewer");
function close() { open = null; viewer().close(); }
function show(name: string) {
  const p = items.find((x) => x.name === name), list = versionsOf(name), at = tops.indexOf(list[0]!);
  if (!p) return close();
  if (open !== name) editError = "";
  open = name;
  const v = viewer(), i = p.info, able = editors();
  const facts = [i.model_name, i.width && i.height ? `${i.width}×${i.height}` : "", i.steps ? `${i.steps} passi` : "", i.seed !== undefined ? `seed ${i.seed}` : "", i.elapsed_s ? `${n(i.elapsed_s, 1)} s` : "", when(p.created), p.dir === state!.pictures.usual ? "" : p.dir].filter(Boolean).map(esc).join(" · ");
  v.innerHTML = `<div class="stage"><img src="${esc(src(name))}" alt="${esc(i.prompt ?? name)}" title="Clic per la grandezza reale"></div>${list.length > 1 ? `<nav class="versions" aria-label="Versioni">${history(list, name)}</nav>` : ""}
  <div class="caption"><p class="prompt">${esc(i.prompt ?? name)}</p><p class="dim small">${facts}</p>
  ${able.length ? `<form id="editForm" class="row"><input name="change" class="grow" aria-label="Modifica da fare" autocomplete="off" required>${able.length > 1 ? `<select name="model" aria-label="Modello">${able.map((m) => `<option value="${esc(m.id)}" ${m.id === i.model ? "selected" : ""}>${esc(m.name)}</option>`).join("")}</select>` : ""}<label class="row" id="fast" title="Il modello rilegge una copia più piccola dell'immagine: fa prima, ma i dettagli fini possono cambiare."><input type="checkbox" name="fast">Veloce</label><button class="primary">Modifica</button>${button("cancelDraw", "", "Annulla")}</form><p class="small" id="editStatus" role="status"></p>` : ""}
  <div class="row">${button("step", "-1", "Precedente", "", at === 0 ? "disabled" : "")}${button("step", "1", "Successiva", "", at === tops.length - 1 ? "disabled" : "")}<span class="dim small grow">${at + 1} di ${tops.length}</span>${i.prompt && i.model && !i.edited_from ? button("reuse", "", "Riusa descrizione", "quiet") : ""}${bridge ? button("reveal", "", "Mostra nella cartella", "quiet") : `<a class="button" href="${esc(src(name))}" download="${esc(name)}">Salva copia</a>`}${button("deleteOpen", "", "Elimina", "quiet")}${button("closeViewer", "", "Chiudi")}</div></div>`;
  const stage = v.querySelector<HTMLElement>(".stage")!;
  stage.onclick = () => stage.classList.toggle("full");
  openVersions(v);
  const form = v.querySelector<HTMLFormElement>("#editForm");
  if (form) {
    const input = form.elements.namedItem("change") as HTMLInputElement;
    input.value = change;
    input.oninput = () => { change = input.value; editError = ""; editStatus(); };
    const quick = form.elements.namedItem("fast") as HTMLInputElement;
    quick.checked = fast;
    $("fast").hidden = Math.min(i.width ?? 0, i.height ?? 0) <= 1024; // that small there is nothing to gain
    form.onchange = () => { fast = quick.checked; editStatus(); };
    form.onsubmit = async (ev) => {
      ev.preventDefault(); ev.stopPropagation();
      editError = "";
      try { editing = (await call("POST", "/api/draw", { model: editModel(form).id, prompt: input.value, edit: name, fast: fast && !$("fast").hidden })).id; } catch (e) { editError = (e as Error).message; }
      editStatus();
    };
    editStatus();
  }
  if (!v.open) { v.onclose = () => { open = null; v.replaceChildren(); }; v.showModal(); }
}
const step = (by: number) => { const p = items[items.findIndex((x) => x.name === open) + by]; if (p) show(p.name); };
async function removeOpen() {
  const at = items.findIndex((p) => p.name === open), next = items[at + 1] ?? items[at - 1];
  if (open && await remove([open]) && next) show(next.name);
}

export const imageActions: Record<string, (arg: string) => unknown> = {
  sizes: chooseSizes, folder: () => chooseFolder(pictures()),
  cancelDraw: () => call("POST", "/api/draw/cancel"),
  pickAll: () => { for (const p of tops) chosen.add(p.name); gallery(); },
  pickNone: () => { chosen.clear(); gallery(); },
  deletePictures: () => remove([...chosen].flatMap((c) => versionsOf(c).map((p) => p.name))),
  importPicture,
  step: (by) => step(Number(by)),
  closeViewer: close,
  deleteOpen: removeOpen,
  reveal: () => bridge!.reveal(open!),
  reuse: () => {
    const i = items.find((p) => p.name === open)!.info, form = $<HTMLFormElement>("draw");
    const set = (name: string, value: string) => { const el = form.elements.namedItem(name) as HTMLSelectElement | HTMLTextAreaElement, before = el.value; el.value = value; if (el.value !== value) el.value = before; draft[name] = el.value; };
    set("prompt", i.prompt ?? ""); set("model", i.model ?? ""); fillSizes(form); set("size", `${i.width}x${i.height}`); remember(form);
    close();
    form.querySelector("textarea")!.focus();
  },
};

export async function draw(form: HTMLFormElement) {
  remember(form); // also when it was never touched
  await call("POST", "/api/draw", { ...Object.fromEntries(new FormData(form)), ...(once ? { dir: once } : {}) });
  once = null;
}

document.addEventListener("keydown", (ev) => {
  if (viewer().open) {
    if (/INPUT|SELECT/.test((ev.target as HTMLElement).tagName)) return;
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
