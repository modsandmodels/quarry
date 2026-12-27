import { $, apply, button, call, esc, n, put, state } from "./app.ts";

/** Models an agent could really be answered by. */
const usable = () => state!.models.filter((m) => m.kind === "text" && !m.problem && state!.backends.some((b) => b.id === m.backend && b.detection.installed));

const row = (title: string, help: string, control: string, error: string | null = null, id = "") => `<div class="row"><div class="grow"><${id ? `label for="${id}"` : "div"}>${title}</${id ? "label" : "div"}><p class="dim small">${help}</p>${error ? `<p class="bad small">${esc(error)}</p>` : ""}</div>${control}</div>`;

export function settings() {
  const s = state!, c = s.settings, texts = usable();
  const idle = [...new Set([0, 5, 15, 30, 60, 120, c.idleMinutes])].sort((x, y) => x - y).map((m) => `<option value="${m}" ${m === c.idleMinutes ? "selected" : ""}>${m === 0 ? "Mai" : m % 60 ? `Dopo ${n(m, m % 1 ? 1 : 0)} minuti` : m === 60 ? "Dopo 1 ora" : `Dopo ${m / 60} ore`}</option>`).join("");
  put("view", `<div class="row"><h2 class="grow">Agenti</h2>${button("agents", "", "Scegli i modelli", "primary")}</div>
  <div class="list">${s.agents.map((a) => { const count = texts.filter((m) => !a.except.includes(m.id)).length;
    return row(esc(a.name), !a.found ? "Non trovato su questo computer." : !a.on ? "Non collegato." : `Vede ${count === texts.length ? "tutti i modelli" : count === 1 ? "1 modello" : `${n(count)} modelli su ${n(texts.length)}`}. Quelli nuovi si aggiungono da soli.`, `<input id="agent-${a.id}" type="checkbox" data-agent="${a.id}" ${a.on ? "checked" : ""} ${a.found || a.on ? "" : "disabled"}>`, a.error, `agent-${a.id}`); }).join("")}
  ${row("Modelli come strumenti (MCP)", `Altri modelli, anche non locali, possono usare i tuoi: prima di ogni uso Quarry controlla memoria libera e modello caricato. OpenCode si collega da solo, gli altri con <code>http://127.0.0.1:${location.port}/mcp</code>`, `<input id="mcp" type="checkbox" data-set="mcp" ${c.mcp ? "checked" : ""}>`, null, "mcp")}</div>
  <div class="row"><h2 class="grow">Cartelle dei modelli</h2>${button("addDir", "", "Aggiungi cartella", "quiet")}</div>
  <div class="list">${c.modelDirs.map((d) => `<div class="row"><div class="grow clip">${esc(d)}</div>${button("removeDir", d, "Rimuovi", "quiet")}</div>`).join("") || `<div class="row dim">Nessuna cartella.</div>`}</div>
  <h2>Hugging Face</h2><div class="list">${row(s.hub.user ? `Accesso eseguito come ${esc(s.hub.user)}` : "Accesso non eseguito", "Serve solo per i modelli privati o con condizioni da accettare.", s.hub.user ? button("hubLogout", "", "Esci") : button("hubLogin", "", "Accedi"))}</div>
  <h2>Funzionamento</h2><div class="list">${c.autostart === null ? "" : row("Avvia Quarry con il computer", "Parte nel vassoio, senza finestra e senza caricare modelli: il primo si carica al primo messaggio.", `<input id="autostart" type="checkbox" data-set="autostart" ${c.autostart ? "checked" : ""}>`, null, "autostart")}
  ${row("Scarica il modello se non lo usi", "Libera VRAM e RAM. Il messaggio successivo lo ricarica.", `<select id="idle" data-set="idleMinutes" style="width:auto">${idle}</select>`, null, "idle")}</div>
  <h2>API locale</h2><p><code>http://127.0.0.1:${location.port}/v1</code></p><p class="dim small">Compatibile con OpenAI e raggiungibile solo da questo computer.</p><p class="dim small" style="margin-top:32px">Quarry ${esc(s.version)}</p>`);
}

/** Which agent sees which model, all in one table. */
export function chooseModels() {
  const s = state!, d = $<HTMLDialogElement>("dialog"), agents = s.agents.filter((a) => a.found), models = usable();
  d.onclose = null;
  d.innerHTML = `<form><h1>Modelli per gli agenti</h1>${!agents.length ? `<p class="dim" style="margin:16px 0">Non trovo OpenCode, dsh o pi su questo computer.</p>` : !models.length ? `<p class="dim" style="margin:16px 0">Aggiungi prima un modello.</p>`
    : `<div class="matrix"><table><thead><tr><th scope="col">Modello</th>${agents.map((a) => `<th scope="col"><label>${esc(a.name)}<input type="checkbox" data-column="${a.id}" aria-label="Tutti i modelli per ${esc(a.name)}"></label></th>`).join("")}</tr></thead><tbody>${models.map((m) => `<tr><th scope="row">${esc(m.name)}</th>${agents.map((a) => `<td><input type="checkbox" data-agent-model="${a.id}" value="${esc(m.id)}" ${a.on && !a.except.includes(m.id) ? "checked" : ""} aria-label="${esc(m.name)} in ${esc(a.name)}"></td>`).join("")}</tr>`).join("")}</tbody></table></div>`}
  <p class="bad" id="formError" role="alert"></p><div class="row">${agents.length && models.length ? `<button class="primary">Salva</button>` : ""}<button type="button" data-act="close">Chiudi</button></div></form>`;
  const form = d.querySelector("form")!, boxes = (a: string) => [...form.querySelectorAll<HTMLInputElement>(`[data-agent-model="${a}"]`)];
  const heads = () => { for (const h of form.querySelectorAll<HTMLInputElement>("[data-column]")) { const b = boxes(h.dataset.column!), on = b.filter((x) => x.checked).length; h.checked = on === b.length; h.indeterminate = on > 0 && on < b.length; } };
  heads();
  form.onchange = (ev) => { const t = ev.target as HTMLInputElement; if (t.dataset.column) for (const b of boxes(t.dataset.column)) b.checked = t.checked; heads(); };
  form.onsubmit = async (ev) => {
    ev.preventDefault();
    const shown = new Set(models.map((m) => m.id)), go = form.querySelector<HTMLButtonElement>("button.primary")!;
    const wanted = Object.fromEntries(agents.map((a) => { const b = boxes(a.id), on = b.some((x) => x.checked);
      // Choices about models that are away for now are kept.
      return [a.id, { on, except: on ? [...a.except.filter((id) => !shown.has(id)), ...b.filter((x) => !x.checked).map((x) => x.value)] : a.except }]; }));
    go.disabled = true;
    try { apply(await call("PATCH", "/api/settings", { agents: wanted })); d.close(); } catch (e) { $("formError").textContent = (e as Error).message; go.disabled = false; }
  };
  d.showModal();
}
