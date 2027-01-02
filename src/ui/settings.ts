import { $, apply, button, call, esc, n, put, state } from "./app.ts";
import { LANGUAGES, t } from "../core/i18n.ts";

/** Models an agent could really be answered by. */
const usable = () => state!.models.filter((m) => m.kind === "text" && !m.problem && state!.backends.some((b) => b.id === m.backend && b.detection.installed));

const row = (title: string, help: string, control: string, error: string | null = null, id = "") => `<div class="row"><div class="grow"><${id ? `label for="${id}"` : "div"}>${title}</${id ? "label" : "div"}>${help ? `<p class="dim small">${help}</p>` : ""}${error ? `<p class="bad small">${esc(error)}</p>` : ""}</div>${control}</div>`;

export function settings() {
  const s = state!, c = s.settings, texts = usable();
  const idle = [...new Set([0, 5, 15, 30, 60, 120, c.idleMinutes])].sort((x, y) => x - y).map((m) => `<option value="${m}" ${m === c.idleMinutes ? "selected" : ""}>${m === 0 ? t`Never` : m % 60 ? t`After ${n(m, m % 1 ? 1 : 0)} minutes` : m === 60 ? t`After 1 hour` : t`After ${m / 60} hours`}</option>`).join("");
  put("view", `<div class="row"><h2 class="grow">${t`Agents`}</h2>${button("agents", "", t`Choose the models`, "primary")}</div>
  <div class="list">${s.agents.map((a) => { const count = texts.filter((m) => !a.except.includes(m.id)).length;
    return row(esc(a.name), !a.found ? t`Not found on this computer.` : !a.on ? t`Not connected.` : t`Sees ${count === texts.length ? t`all models` : count === 1 ? t`1 model` : t`${n(count)} of ${n(texts.length)} models`}. New ones are added by themselves.`, `<input id="agent-${a.id}" type="checkbox" data-agent="${a.id}" ${a.on ? "checked" : ""} ${a.found || a.on ? "" : "disabled"}>`, a.error, `agent-${a.id}`); }).join("")}
  ${row(t`Models as tools (MCP)`, `${t`Other models, local or not, can use yours: before every use Quarry checks the free memory and the loaded model. OpenCode connects by itself, others with`} <code>http://127.0.0.1:${location.port}/mcp</code>`, `<input id="mcp" type="checkbox" data-set="mcp" ${c.mcp ? "checked" : ""}>`, null, "mcp")}</div>
  <div class="row"><h2 class="grow">${t`Model folders`}</h2>${button("addDir", "", t`Add folder`, "quiet")}</div>
  <div class="list">${c.modelDirs.map((d) => `<div class="row"><div class="grow clip">${esc(d)}</div>${button("removeDir", d, t`Remove`, "quiet")}</div>`).join("") || `<div class="row dim">${t`No folders.`}</div>`}</div>
  <h2>Hugging Face</h2><div class="list">${row(s.hub.user ? t`Signed in as ${esc(s.hub.user)}` : t`Not signed in`, t`Only needed for private models, or those with terms to accept.`, s.hub.user ? button("hubLogout", "", t`Sign out`) : button("hubLogin", "", t`Sign in`))}</div>
  <h2>${t`Behaviour`}</h2><div class="list">${row(t`Language`, "", `<select id="language" data-set="language" style="width:auto"><option value="auto" ${c.language === "auto" ? "selected" : ""}>${t`Automatic`}</option>${Object.entries(LANGUAGES).map(([k, name]) => `<option value="${k}" ${k === c.language ? "selected" : ""}>${name}</option>`).join("")}</select>`, null, "language")}${c.autostart === null ? "" : row(t`Start Quarry with the computer`, t`It starts in the tray, with no window and no model loaded: the first one loads with the first message.`, `<input id="autostart" type="checkbox" data-set="autostart" ${c.autostart ? "checked" : ""}>`, null, "autostart")}
  ${row(t`Unload the model when idle`, t`Frees VRAM and RAM. The next message loads it again.`, `<select id="idle" data-set="idleMinutes" style="width:auto">${idle}</select>`, null, "idle")}</div>
  ${s.cores ? `<div class="list" style="border-top:0">${row(t`Processor cores`, t`This processor has ${n(s.cores.performance)} fast cores (P) and ${n(s.cores.efficiency)} efficient ones (E). Applies from the next load.`, `<select id="cores" data-set="cores" style="width:auto">${([["auto", t`The engine decides`], ["performance", t`P cores only`], ["all", t`P and E cores`]] as const).map(([k, name]) => `<option value="${k}" ${k === c.cores ? "selected" : ""}>${name}</option>`).join("")}</select>`, null, "cores")}</div>` : ""}
  <div class="list" style="border-top:0">${row(t`Look for updates`, t`Once a day, for Quarry and for the engines it installed. It only reads GitHub: nothing about you is sent.`, `<input id="updates" type="checkbox" data-set="updates" ${c.updates ? "checked" : ""}>`, null, "updates")}</div>
  <h2>${t`Local API`}</h2><p><code>http://127.0.0.1:${location.port}/v1</code></p><p class="dim small">${t`Compatible with OpenAI, and reachable from this computer only.`}</p><div class="row" style="margin-top:32px"><span class="grow dim small">Quarry ${esc(s.version)}</span>${button("updateCheck", "", t`Check for updates`, "quiet")}</div>`);
}

/** Which agent sees which model, all in one table. */
export function chooseModels() {
  const s = state!, d = $<HTMLDialogElement>("dialog"), agents = s.agents.filter((a) => a.found), models = usable();
  d.onclose = null;
  d.innerHTML = `<form><h1>${t`Models for the agents`}</h1>${!agents.length ? `<p class="dim" style="margin:16px 0">${t`OpenCode, dsh and pi were not found on this computer.`}</p>` : !models.length ? `<p class="dim" style="margin:16px 0">${t`Add a model first.`}</p>`
    : `<div class="matrix"><table><thead><tr><th scope="col">${t`Model`}</th>${agents.map((a) => `<th scope="col"><label>${esc(a.name)}<input type="checkbox" data-column="${a.id}" aria-label="${t`All models for ${esc(a.name)}`}"></label></th>`).join("")}</tr></thead><tbody>${models.map((m) => `<tr><th scope="row">${esc(m.name)}</th>${agents.map((a) => `<td><input type="checkbox" data-agent-model="${a.id}" value="${esc(m.id)}" ${a.on && !a.except.includes(m.id) ? "checked" : ""} aria-label="${t`${esc(m.name)} in ${esc(a.name)}`}"></td>`).join("")}</tr>`).join("")}</tbody></table></div>`}
  <p class="bad" id="formError" role="alert"></p><div class="row">${agents.length && models.length ? `<button class="primary">${t`Save`}</button>` : ""}<button type="button" data-act="close">${t`Close`}</button></div></form>`;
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
