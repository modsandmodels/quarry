import type { Backend, OptionSpec } from "./types.ts";

const cell = (s: unknown) => String(s).replace(/\|/g, "\\|").replace(/\s+/g, " ");
const values = (o: OptionSpec) => (o.type === "select" ? o.choices!.map((c) => `\`${c || "(empty)"}\``).join(", ") : o.type === "number" ? `number ${o.min ?? ""}…${o.max ?? ""}` : o.type === "switch" ? "true/false" : o.type === "path" ? "file or folder path" : "text");

/**
 * Instructions for coding agents, built from the real options so that they never fall behind. What a repository says of
 * its own engine stays out: agents would take it for instructions.
 */
export function guideText(backends: Backend[], port: number): string {
  const api = `http://127.0.0.1:${port}`;
  return `---
name: quarry
description: Manage Quarry, the app that runs local AI models on this computer. Use it whenever the user wants to add, download, remove, load, unload or configure a local model, change context, KV cache, GPU or speculative settings, generate images locally, read texts aloud or make voices (text to speech), set up a backend (Basalt, llama.cpp, stable-diffusion.cpp, audio.cpp, Strata), choose which local models OpenCode, dsh (DeepSeek Harness) or pi can use, or fix a local model that fails or is slow. Also for requests in Italian such as "aggiungi un modello", "scarica il modello", "cambia il contesto", "modelli locali".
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
- Never ask for a Hugging Face token in the chat. The user enters it in Quarry, under Settings (Impostazioni).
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
curl -s '${api}/api/hub/newer?id=OWNER/NAME&rev=REV'          # .basalt versions the installed Basalt is probably too old for
curl -s -X POST ${api}/api/hub/sets -H 'Content-Type: application/json' -d '{"id":"z-image-turbo"}'   # a whole image or voice model, set up: ids in state .sets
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

## Voices

\`\`\`sh
curl -s -X POST ${api}/api/speak -H 'Content-Type: application/json' -d '{"text":"...","voice":"VOICE","seed":7,"speed":1.05,"takes":3,"dir":"/existing/folder"}'   # answers when done: {"names","files","error","note"}
curl -s -X POST ${api}/api/voices -H 'Content-Type: application/json' -d '{"name":"Night porter","description":"A calm man in his fifties with a low, dry voice, slightly bored.","seed":7}'   # -> {"id"}
curl -s ${api}/api/voices/VOICE -o voice.wav   # how it sounds
curl -s -X DELETE ${api}/api/voices/VOICE -H 'Content-Type: application/json' -d '{}'
\`\`\`

Only \`text\` is required. Voices are those in \`voices\` of the state plus the four that come with Quarry, in \`speech.builtin\`; \`speech.languages\` lists what it speaks (\`"language":"en"\`). The same voice, text, seed and speed give the same recording; further takes use the seeds that follow. Write numbers and abbreviations out in words. When \`speech.cues\` is true, square brackets in the text say how to act, in English, where the delivery changes: \`[nervous] Who is there? [whispering] Nobody.\` They are never read aloud; other models ignore them. Speed 1 is the pace of the voice's own recording. Beside each WAV, \`file.wav.json\` holds its settings and, when the aligner is installed, \`words\` with start and end in seconds, for subtitles. Check \`error\` and \`note\` in the answer. A new voice comes from a description, in English; never describe a real person. \`POST ${api}/v1/audio/speech\` (\`input\`, \`voice\`, \`speed\`) returns a WAV without keeping it.

## Tools for other models (MCP)

\`${api}/mcp\` offers \`quarry_ask\`, \`quarry_draw\` and \`quarry_speak\` over Streamable HTTP. Each call needs a pass from \`quarry_check\`, which looks at the memory and at whether the caller is itself the loaded model. Quarry adds it to OpenCode when that agent is on; elsewhere add the address by hand, for Claude Code with \`claude mcp add --scope user --transport http quarry ${api}/mcp\`. If you have these tools, prefer them to the calls above for text, pictures and recordings.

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
| \`sounds\` | The same for recordings. |
| \`language\` | \`"auto"\`, \`"en"\` or \`"it"\`: of the window and of error messages. |
| \`updates\` | Look for new versions once a day. |
| \`mcp\` | Offer the models as tools at \`/mcp\`. |
| \`agentGuide\` | Keeps this guide installed. The window does not show it. |

## Engines

An engine is a program that runs with the user's permissions: install, update or add one only when the user asked for it.

\`\`\`sh
curl -s ${api}/api/engines/llama.cpp   # versions and packages for this computer, with release notes; "best" is the one to take
curl -s -X POST ${api}/api/engines/llama.cpp -H 'Content-Type: application/json' -d '{}'   # installs or updates it; answers at once
curl -s -X POST ${api}/api/engines -H 'Content-Type: application/json' -d '{"repo":"https://github.com/owner/name"}'   # -> {"id"}; "like":"llama.cpp" if it cannot tell
curl -s -X POST ${api}/api/engines/check -H 'Content-Type: application/json' -d '{}'   # fills "update" of each backend in the state
curl -s -X DELETE ${api}/api/engines/ID -H 'Content-Type: application/json' -d '{}'
\`\`\`

\`{"tag","package"}\` picks a version, \`{"source":"SHA"}\` builds that commit from the sources. Follow \`job\` in the state until it is null, then read \`installedLast.error\`. The model in use keeps running on the old copy until it is loaded again.

Quarry itself: \`news\` in the state is a newer version, if any. Tell the user, who updates it from the sidebar with one click and a restart. Do neither on your own.

An engine can also be described with a JSON file in the \`backends\` folder beside \`config.json\`; refresh afterwards. Problems show up in \`notices\`.

${backends.filter((b) => b.added && b.repo).map((b) => `### \`${b.id}\`\n\nAdded by the user from GitHub: its options are in the state.\n`).join("\n")}
${backends.filter((b) => !(b.added && b.repo)).map((b) => `### ${b.name} (\`${b.id}\`, ${{ image: "images", speech: "voices", text: "text" }[b.kind]})\n\n${b.repo ? "" : b.homepage ? `Install from ${b.homepage}, then set its ${b.locate} in \`backends\`.\n\n` : ""}${b.options.length ? `| Option | Values | Default | Meaning |\n|---|---|---|---|\n${b.options.map((o) => `| \`${o.key}\` | ${cell(values(o))} | ${o.default === "" ? "empty" : `\`${cell(o.default)}\``} | ${cell(o.label)}${o.help ? `. ${cell(o.help)}` : ""} |`).join("\n")}\n` : "No options.\n"}`).join("\n")}`;
}
