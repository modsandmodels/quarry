import type { Item } from "../core/gallery.ts";
import type { SoundInfo } from "../core/speech.ts";
import type { Model } from "../core/types.ts";
import { $, apply, bridge, button, call, esc, n, put, state, time, toast } from "./app.ts";
import { chooseFolder } from "./images.ts";

type Take = Item<SoundInfo>;
let items: Take[] = [], loadedVersion = -1, loading = false, seenResult = 0;
/** A folder for the next recordings only. */
let once: string | null = null;
const draft: Record<string, string> = { speed: "1", takes: "1" };
const LANGUAGES: Record<string, string> = { en: "Inglese", de: "Tedesco", es: "Spagnolo", fr: "Francese", ja: "Giapponese", ko: "Coreano", zh: "Cinese", it: "Italiano", pt: "Portoghese" };

const models = () => state!.models.filter((m) => m.kind === "speech");
const chosen = (): Model => models().find((m) => m.id === draft.model) ?? models()[0]!;
const src = (name: string) => `/api/sounds/${encodeURIComponent(name)}`;
const field = (name: string) => $<HTMLFormElement>("speak").elements.namedItem(name) as HTMLInputElement;

export function voice() {
  const s = state!, list = models(), d = s.speaking;
  put("view", `<h2>Voce</h2><form id="speak"><div class="form">${list.length > 1 ? `<label class="wide">Modello<select name="model">${list.map((m) => `<option value="${esc(m.id)}">${esc(m.name)}</option>`).join("")}</select></label>` : ""}
  <label class="wide">Testo<textarea name="text" rows="5" maxlength="5000" required></textarea><span class="dim small" id="textHint"></span></label>
  <label>Voce<select name="voice"></select></label><label>Lingua<select name="language"></select></label>
  <label>Velocità<input name="speed" type="number" min="0.5" max="2" step="0.05" required></label><label>Versioni<input name="takes" type="number" min="1" max="8" step="1" required></label>
  <label>Seme<input name="seed" type="number" min="0" max="2147483647" step="1" placeholder="A caso"><span class="dim small">Stessa voce, stesso testo e stesso seme danno lo stesso audio.</span></label></div>
  <div class="row"><button class="primary" id="speakButton" data-key="speak">Genera</button>${button("voices", "", "Voci", "quiet")}${button("voiceOptions", "", "Opzioni", "quiet")}<span class="grow"></span><span class="dim" id="speakPhase" role="status"></span>${button("cancelSpeak", "", "Annulla", "", 'id="speakCancel"')}</div>
  <div class="row folder"><span class="dim small clip" id="folder"></span>${button("soundFolder", "", "Cambia", "quiet")}</div><p class="dim small">Il modello di testo viene scaricato e torna al messaggio successivo.</p></form>
  <div class="row"><h2 class="grow" id="takesTitle"></h2></div><div id="takes"></div>`);
  const form = document.getElementById("speak") as HTMLFormElement | null;
  if (!form) return;
  if (!form.dataset.filled) {
    form.dataset.filled = "yes";
    for (const el of form.querySelectorAll<HTMLInputElement>("[name]")) { if (draft[el.name] !== undefined) el.value = draft[el.name]!; el.oninput = () => { draft[el.name] = el.value; if (el.name === "model") fill(); }; }
  }
  fill();
  $("folder").textContent = $("folder").title = once ? `Solo i prossimi audio vanno in ${once}` : `Salvo in ${s.sounds.dir}`;
  $<HTMLButtonElement>("speakButton").disabled = d !== null;
  $("speakCancel").hidden = d === null || d.cancelling;
  $("speakPhase").textContent = !d ? "" : d.cancelling ? "Annullo alla fine di questa versione" : s.engine.status === "loading" ? "Carico il motore" : `Genero${d.takes > 1 ? ` la versione ${d.take} di ${d.takes}` : ""} · ${time(Date.now() - d.since)}`;
  if (s.sounds.version !== loadedVersion) void reload();
  takes();
}

/** Voices and languages of the chosen model; the choice stays when it still exists. */
function fill() {
  const m = chosen(), mine = state!.voices, voices = field("voice") as unknown as HTMLSelectElement, languages = field("language") as unknown as HTMLSelectElement;
  const put = (el: HTMLSelectElement, html: string, want: string | undefined) => {
    if (el.dataset.of === html || el.matches(":open")) return;
    el.dataset.of = html; el.innerHTML = html;
    if (want) el.value = want;
    if (el.selectedIndex < 0) el.selectedIndex = 0;
  };
  const group = (label: string, l: { id: string; name: string }[]) => (l.length ? `<optgroup label="${label}">${l.map((v) => `<option value="${esc(v.id)}">${esc(v.name)}</option>`).join("")}</optgroup>` : "");
  $("textHint").textContent = `Scrivi numeri e sigle in lettere: li legge meglio.${m.speech?.cues ? " Tra parentesi quadre, in inglese, come recitare: [whispering], [angry, shouting]." : ""}`;
  put(voices, group("Create da te", mine) + group("Del modello", m.speech?.builtin ?? []), draft.voice);
  put(languages, (m.speech?.languages ?? []).map((l) => `<option value="${esc(l)}">${esc(LANGUAGES[l] ?? l)}</option>`).join(""), draft.language ?? "en");
}

async function reload() {
  if (loading) return;
  loading = true;
  const version = state!.sounds.version;
  try { items = (await call("GET", "/api/sounds")).items; } catch (e) { toast((e as Error).message); }
  loadedVersion = version;
  loading = false;
  if (document.getElementById("takes")) voice();
}

/** Recordings by text, newest first. What is already there is never moved, or it would stop playing. */
function takes() {
  const el = $("takes"), old = new Map([...el.children].map((c) => [(c as HTMLElement).dataset.is!, c as HTMLElement])), texts = [...new Set(items.map((t) => t.info.text ?? t.name))], next: HTMLElement[] = [];
  $("takesTitle").textContent = items.length ? "Audio" : "";
  for (const text of texts) {
    const head = old.get(`t:${text}`) ?? Object.assign(document.createElement("p"), { className: "said clip", textContent: text, title: text });
    head.dataset.is = `t:${text}`;
    next.push(head, ...items.filter((t) => (t.info.text ?? t.name) === text).map((t) => old.get(t.name) ?? row(t)));
  }
  next.forEach((node, i) => { if (el.children[i] !== node) el.insertBefore(node, el.children[i] ?? null); });
  while (el.children.length > next.length) el.lastElementChild!.remove();
}

function row(t: Take): HTMLElement {
  const d = document.createElement("div"), i = t.info;
  d.className = "take"; d.dataset.is = t.name;
  d.innerHTML = `<audio controls preload="none" src="${esc(src(t.name))}"></audio><div class="row"><span class="dim small grow">${[i.voice_name, i.duration_s ? `${n(i.duration_s, 1)} s` : "", i.speed && i.speed !== 1 ? `velocità ${n(i.speed, 2)}` : "", i.seed !== undefined ? `seme ${i.seed}` : "", new Date(t.created).toLocaleString("it-IT", { dateStyle: "short", timeStyle: "short" })].filter(Boolean).map(esc).join(" · ")}</span>
  ${i.text ? button("again", t.name, "Riusa", "quiet") : ""}${bridge ? button("revealSound", t.name, "Mostra nella cartella", "quiet") : `<a class="button quiet" href="${esc(src(t.name))}" download="${esc(t.name)}">Salva copia</a>`}${button("deleteSound", t.name, "Elimina", "quiet")}</div>`;
  return d;
}

/** Make a voice from a description, hear it, keep it; and let go of those no longer wanted. */
function voices() {
  const d = $<HTMLDialogElement>("dialog"), mine = state!.voices;
  let heard: { description: string; seed: number } | null = null, url = "", busy = false;
  d.innerHTML = `<form><h1>Voci</h1>${mine.length ? `<div class="list">${mine.map((v) => `<div class="row"><div class="grow"><div class="clip">${esc(v.name)}</div><div class="dim small clip" title="${esc(v.description)}">${esc(v.description)}</div></div><audio controls preload="none" src="/api/voices/${esc(v.id)}"></audio><button type="button" class="quiet" data-drop="${esc(v.id)}">Elimina</button></div>`).join("")}</div>` : ""}
  <h2>Nuova voce</h2><label>Descrizione, in inglese<textarea name="description" rows="3" maxlength="600" placeholder="A calm man in his fifties with a low, dry voice, slightly bored."></textarea></label>
  <div class="row" style="margin:12px 0"><button type="button" id="tryVoice">Ascolta</button><audio id="tried" controls hidden></audio><span class="dim small" id="trying" role="status"></span></div>
  <label>Nome<input name="name" maxlength="80"></label>
  <p class="bad" id="formError" role="alert"></p><div class="row"><button class="primary" id="keepVoice" disabled>Salva la voce</button><button type="button" data-act="close">Chiudi</button></div></form>`;
  const f = d.querySelector("form")!, text = f.elements.namedItem("description") as HTMLTextAreaElement, name = f.elements.namedItem("name") as HTMLInputElement, error = (m: string) => { $("formError").textContent = m; };
  const lock = (on: boolean, why = "") => { busy = on; $("trying").textContent = why; $<HTMLButtonElement>("tryVoice").disabled = on; $<HTMLButtonElement>("keepVoice").disabled = on || !heard || text.value.trim() !== heard.description; };
  text.oninput = () => lock(busy, $("trying").textContent!);
  $("tryVoice").onclick = async () => {
    error("");
    const description = text.value.trim();
    if (!description) return error("Descrivi la voce.");
    lock(true, "Creo la voce…");
    try {
      const r = await fetch("/api/voices/preview", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model: chosen().id, description }) });
      if (!r.ok) throw new Error((await r.json()).error?.message ?? "Non riesco a creare la voce.");
      heard = { description, seed: Number(r.headers.get("x-seed")) };
      if (url) URL.revokeObjectURL(url);
      url = URL.createObjectURL(await r.blob());
      if (!d.open) return;
      const a = $<HTMLAudioElement>("tried");
      a.src = url; a.hidden = false;
      $("tryVoice").textContent = "Provane un'altra";
      void a.play().catch(() => {});
    } catch (e) { error((e as Error).message); }
    if (d.open) lock(false);
  };
  f.onclick = async (ev) => {
    const id = (ev.target as HTMLElement).dataset.drop;
    if (!id || !confirm("Eliminare questa voce? Gli audio già fatti restano.")) return;
    try { await call("DELETE", `/api/voices/${id}`); apply(await call("GET", "/api/state")); voices(); } catch (e) { error((e as Error).message); }
  };
  f.onsubmit = async (ev) => {
    ev.preventDefault();
    if (!heard || busy) return;
    if (!name.value.trim()) return error("Dai un nome alla voce.");
    lock(true, "Salvo…");
    try { const v = await call("POST", "/api/voices", { model: chosen().id, name: name.value, ...heard }); draft.voice = v.id; delete field("voice").dataset.of; apply(await call("GET", "/api/state")); d.close(); }
    catch (e) { error((e as Error).message); lock(false); }
  };
  d.onclose = () => { if (url) URL.revokeObjectURL(url); };
  if (!d.open) d.showModal();
}

export async function speak() {
  const o = Object.fromEntries(new FormData($<HTMLFormElement>("speak"))) as Record<string, string>;
  const wait = call("POST", "/api/speak", { model: chosen().id, text: o.text, voice: o.voice, language: o.language, speed: Number(o.speed), takes: Number(o.takes), ...(o.seed ? { seed: Number(o.seed) } : {}), ...(once ? { dir: once } : {}) });
  once = null;
  await wait;
}

/** Tell the user how it went, on whatever page they are. */
export function spoken() {
  const r = state!.spoken;
  if (!r || r.id === seenResult) return;
  const first = seenResult === 0 && !r.error && !r.note;
  seenResult = r.id;
  if (r.error || r.note) toast((r.error ?? r.note)!); else if (r.names.length && !first) toast(r.names.length === 1 ? "Audio pronto." : `${r.names.length} audio pronti.`);
}

export const voiceActions: Record<string, (arg: string) => unknown> = {
  voices, cancelSpeak: () => call("POST", "/api/speak/cancel"),
  soundFolder: () => chooseFolder({ title: "Dove salvare gli audio", next: "Solo i prossimi", note: "Accanto a ogni audio resta un piccolo file con testo, impostazioni e tempi delle parole. L'elenco mostra anche gli audio delle altre cartelle.", key: "sounds", now: state!.sounds, once: () => once, set: (v) => { once = v; voice(); } }),
  revealSound: (name) => bridge!.reveal(name),
  deleteSound: async (name) => { if (confirm(state!.sounds.trash ? "Spostare questo audio nel cestino?" : "Eliminare questo audio? Non si può annullare.")) await call("POST", "/api/sounds/delete", { names: [name] }); },
  again: (name) => {
    const i = items.find((t) => t.name === name)!.info;
    for (const [k, v] of Object.entries({ text: i.text, voice: i.voice, language: i.language, speed: i.speed, seed: i.seed, takes: 1 })) { const el = field(k), before = el.value; el.value = String(v ?? ""); if (el instanceof HTMLSelectElement && el.selectedIndex < 0) el.value = before; draft[k] = el.value; }
    $("speak").scrollIntoView({ block: "start" });
    field("text").focus();
  },
};
