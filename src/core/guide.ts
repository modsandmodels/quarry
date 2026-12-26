import type { Backend, OptionSpec } from "./types.ts";

const cell = (s: unknown) => String(s).replace(/\|/g, "\\|").replace(/\s+/g, " ");
const values = (o: OptionSpec) => (o.type === "select" ? o.choices!.map((c) => `\`${c || "(empty)"}\``).join(", ") : o.type === "number" ? `number ${o.min ?? ""}…${o.max ?? ""}` : o.type === "switch" ? "true/false" : o.type === "path" ? "file or folder path" : "text");

/** Instructions for coding agents, built from the real options so that they never fall behind. */
export function guideText(backends: Backend[], port: number): string {
  const api = `http://127.0.0.1:${port}`;
  return `---
name: quarry
description: Manage Quarry, the app that runs local AI models on this computer. Use it whenever the user wants to add, download, remove, load, unload or configure a local model, change context, KV cache, GPU or speculative settings, generate images locally, set up a backend (Basalt, llama.cpp, stable-diffusion.cpp, Strata), choose which local models OpenCode, dsh (DeepSeek Harness) or pi can use, or fix a local model that fails or is slow. Also for requests in Italian such as "aggiungi un modello", "scarica il modello", "cambia il contesto", "modelli locali".
---
<!-- Written by Quarry and kept up to date by it: edits are lost. To remove it: PATCH /api/settings {"agentGuide":false}. The same text is at ${api}/agents.md -->

# Quarry

Quarry runs one engine at a time and serves it at \`${api}/v1\` (OpenAI compatible). Everything the window does is also available over HTTP at \`${api}/api/...\`, from this computer only.

## Rules

- Use the API. Do not edit \`config.json\` while Quarry runs: it is overwritten.
- Look first: \`GET /api/state\` lists models, options, backends, settings and downloads. Take ids, option keys and limits from there.
- Changes to a model's options apply the next time it is loaded. Reload only if the user wants it now.
- Loading another model unloads the current one. If \`engine.inFlight\` is above 0 somebody is waiting for a reply: ask before unloading.
- Models are tens of gigabytes. Tell the user the size and get a yes before downloading. Never delete model files unless they ask.
- Never ask for a Hugging Face token in the chat. The user enters it in Quarry, under Impostazioni.
- Every request with a body needs \`Content-Type: application/json\`. Errors come as \`{"error":{"message"}}\`, already written for the user.
- Afterwards check the result with \`GET /api/state\` and report what you saw.

If the connection is refused, Quarry is not running: ask the user to open it. On Linux it is usually \`~/Applications/Quarry/Quarry.AppImage\` (\`--hidden\` starts it in the tray).

\`\`\`sh
curl -s ${api}/api/state
curl -s ${api}/api/logs        # last lines of the engine, for failures
\`\`\`

## Add a model that is already on the disk

Files inside a model folder (\`settings.modelDirs\`) appear by themselves after a refresh. Any other file can be added where it is; it is never moved.

\`\`\`sh
curl -s -X POST ${api}/api/refresh -H 'Content-Type: application/json' -d '{}'
curl -s -X POST ${api}/api/models -H 'Content-Type: application/json' -d '{"path":"/full/path/model.gguf"}'   # -> {"id"}
\`\`\`

\`.basalt\` files run on Basalt, \`.gguf\` on llama.cpp (split files: give the first part), \`strata-*.json\` on Strata. For image models add \`"backend":"stable-diffusion.cpp"\` and then set the paths of the other files (see the options below). A vision projector (\`mmproj*.gguf\`) in the same folder is found by itself. If a model has a \`problem\`, that text says why it cannot load.

## Download from Hugging Face

\`\`\`sh
curl -s '${api}/api/hub/search?format=basalt&q=qwen4'        # format: basalt or gguf
curl -s '${api}/api/hub/repo?id=OWNER/NAME'                  # choices with sizes, rev, projectors
curl -s -X POST ${api}/api/hub/downloads -H 'Content-Type: application/json' -d '{"repo":"OWNER/NAME","rev":"REV","name":"CHOICE NAME"}'
curl -s -X POST ${api}/api/hub/downloads/ID -H 'Content-Type: application/json' -d '{"action":"pause"}'   # pause, resume, cancel
\`\`\`

Pick a format whose backend is installed (\`backends[].detection.installed\`). Optional fields: \`"projector"\` (a path from \`projectors\`, for images) and \`"dir"\` (one of \`settings.modelDirs\`). Progress is in \`downloads\` of the state. Files are checked against their SHA-256 and the model then appears by itself. A size above free RAM plus VRAM cannot run on llama.cpp; Basalt can read the rest from disk, slowly.

## Change a model

\`\`\`sh
curl -s -X PATCH ${api}/api/models/ID -H 'Content-Type: application/json' -d '{"options":{"context":131072}}'
curl -s -X PATCH ${api}/api/models/ID -H 'Content-Type: application/json' -d '{"name":"New name"}'
curl -s -X DELETE ${api}/api/models/ID -H 'Content-Type: application/json' -d '{}'   # leaves the list; the file stays
\`\`\`

Send only the options that change. \`"backend"\` moves the model to another backend and resets its options. Context and KV cache cost memory: if a load fails for lack of memory, lower the context first, then use a smaller KV type. \`parallel\` is how many requests run together, for agents that work side by side; the others wait. Models with \`"single": true\` take one at a time whatever it says.

## Load, unload, try

\`\`\`sh
curl -s -X POST ${api}/api/load   -H 'Content-Type: application/json' -d '{"model":"ID"}'    # answers when ready
curl -s -X POST ${api}/api/unload -H 'Content-Type: application/json' -d '{}'
curl -s ${api}/v1/chat/completions -H 'Content-Type: application/json' -d '{"model":"ID","max_tokens":50,"messages":[{"role":"user","content":"Hi"}]}'
\`\`\`

Loading is not needed before chatting: a request loads the model it names. If you yourself run on a Quarry model, loading another one stops you: tell the user instead.

## Images

\`\`\`sh
curl -s -X POST ${api}/api/draw -H 'Content-Type: application/json' -d '{"model":"ID","prompt":"...","size":"1024x1024"}'   # optional: seed, negative_prompt, dir (a folder for this picture only). Sides up to 4096, multiples of the model's sizes.step
curl -s ${api}/api/state   # "drawing" is the one under way, "drawn" the last result with its file names
curl -s ${api}/api/pictures
\`\`\`

Each image model has \`sizes\` in the state: \`known\` (the model Quarry recognised, or null), \`source\` (where its sizes come from), \`native\` (the sizes it is made for; common ones when nothing is known), \`shown\` (the menu in the window). Prefer a size from \`native\`. If \`framed\` is true the model wants English: translate the description yourself, but not words to be written in the picture. A model with \`edit\` also changes pictures: send \`"edit":"NAME.png"\` with the change as the prompt and no size; add \`"fast":true\` only if the user prefers speed to fine detail. The result is a new version, the picture itself stays. To change the menu send both lists: \`added\` holds sizes outside \`native\`, \`hidden\` those of \`native\` to leave out; \`null\` goes back to the start.

\`\`\`sh
curl -s -X PATCH ${api}/api/models/ID -H 'Content-Type: application/json' -d '{"sizes":{"added":["1600x640"],"hidden":["4096x4096"]}}'
\`\`\`

\`GET /api/draw/estimate?model=ID&size=1024x1024\` says how long a picture would take. When \`sizes.cfg\` is a number the model works with that CFG only, and Quarry uses it whatever the options say.

Pictures are kept in \`pictures.dir\`. \`POST /api/draw/cancel\` stops the current one.

## Settings

\`PATCH /api/settings\` with any of these:

| Field | Meaning |
|---|---|
| \`modelDirs\` | Folders scanned for models. Send the whole list. |
| \`backends\` | \`{"basalt":"/folder/of/basalt"}\`: where a backend is installed. |
| \`idleMinutes\` | Unload after this many idle minutes. 0 = never. |
| \`autostart\` | Start with the computer. \`null\` in the state means not available. |
| \`port\` | From the next start. |
| \`agents\` | \`{"opencode":{"on":true,"except":["ID"]}}\`. Which models OpenCode, \`dsh\` and \`pi\` see: all, minus those in \`except\`. Quarry writes only its own provider in their configuration. |
| \`pictures\` | \`{"dir":"/full/path"}\`: where new pictures go. \`null\` is the usual folder. |
| \`agentGuide\` | Keeps this guide installed. The window does not show it. |

## Backends and their options

A backend Quarry does not know can be added with a JSON file in the \`backends\` folder beside \`config.json\`; refresh afterwards. Problems show up in \`notices\`.

${backends.map((b) => `### ${b.name} (\`${b.id}\`, ${b.kind === "image" ? "images" : "text"})\n\n${b.homepage ? `Install from ${b.homepage}, then set its ${b.locate} in \`backends\`.\n\n` : ""}${b.options.length ? `| Option | Values | Default | Meaning |\n|---|---|---|---|\n${b.options.map((o) => `| \`${o.key}\` | ${cell(values(o))} | ${o.default === "" ? "empty" : `\`${cell(o.default)}\``} | ${cell(o.label)}${o.help ? `. ${cell(o.help)}` : ""} |`).join("\n")}\n` : "No options.\n"}`).join("\n")}`;
}
