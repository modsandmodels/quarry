# Local API

Base address: `http://127.0.0.1:7411`. Requests must come from this computer (on Linux, from the same user), and a browser page only from Quarry itself. Changes under `/api` need `Content-Type: application/json`. Errors are `{"error":{"message","type","code"}}`.

## Models

| Request | Does |
| --- | --- |
| `GET /v1/models` | Lists models that are complete and whose engine is installed. `status.value` is `loaded` or `unloaded`. |
| `POST /v1/chat/completions`, `/v1/completions`, `/v1/messages`, `/v1/responses`, `/v1/embeddings` | Loads the request's `model` if needed, then passes the request to its engine. The engine decides which of these it supports. |
| `POST /v1/audio/speech` | Reads `input` aloud with a voice model and returns a WAV, which is not kept. Accepts `voice`, `speed`, `seed`, `language`. |
| `POST /v1/images/generations` | The same for an image model. Accepts `prompt`, `size`, `n`, `steps`, `cfg`, `seed`, `negative_prompt`. |

While a model loads, a streaming request receives `: loading` comments after 4 seconds. A failure after that arrives as an event with an `error` object. Before that, and for requests that do not stream, it is an HTTP error:

| Code | Meaning |
| --- | --- |
| 404 | Unknown model |
| 422 | Missing, corrupt or incomplete file |
| 424 | Engine not installed |
| 502 | The engine stopped while replying |
| 503 | The engine did not load the model |
| 507 | Not enough memory |

## Status

`GET /api/status` is made for small clients such as the OpenCode plugin. `version` changes if a field changes meaning.

```json
{
  "version": 1, "status": "ready", "progress": null, "load": null, "error": null, "warning": null, "inFlight": 0, "waiting": 0,
  "model": { "id": "qwen4", "name": "Qwen4 35B", "moe": true },
  "backend": { "id": "basalt", "name": "Basalt", "metrics": ["promptTps", "decodeTps", "expertHit"] },
  "metrics": { "at": 1798119376000, "promptTps": 316, "decodeTps": 121.4, "expertHit": 0.645, "expertSsd": null },
  "system": { "ram": { "usedMiB": 1, "totalMiB": 2, "availableMiB": 1 }, "gpus": [], "engine": { "ramMiB": 1, "vramMiB": 1 } }
}
```

- `status`: `idle`, `loading`, `ready`, `stopping` or `error`.
- `load`: while loading, `{"phase", "progress", "loadedGiB", "elapsedMs", "etaMs"}`, refreshed every second. `phase` is `starting`, `weights` or `finishing`. `progress` (0 to 1) is what the engine says it has placed, and stays `null` if it does not say. `etaMs` is an estimate from the speed of this load and the previous load of the same model, or `null` when neither is known.
- `metrics` describe the last finished reply. `null` means not measured. `backend.metrics` lists what the engine can report at all.
- `promptTps` counts only tokens that were read, not those reused from the cache. Shares go from 0 to 1.
- `expertHit` is the share of expert lookups found in VRAM.

## Control

| Request | Body |
| --- | --- |
| `POST /api/load` | `{"model"}`. Answers when the model is ready. |
| `POST /api/unload` | `{"force"}`. 409 while a reply is running, unless forced. |
| `GET /api/state`, `GET /api/events` | Everything the interface shows, once or as an event stream. |
| `GET /api/logs` | The engine's output. |
| `POST /api/refresh` | Looks for models and engines again. |
| `POST /api/models` | `{"path", "backend"}` |
| `PATCH /api/models/ID` | `{"name", "backend", "options", "hidden", "sizes", "size"}`. `size` is the size last picked for an image model, given back as `sizes.last`. `sizes` is for image models: `{"added", "hidden"}`, the changes to the sizes the model is made for, or `null` to drop them. The state gives each image model `sizes` with `known`, `source`, `step`, `native`, `added`, `hidden` and `shown`, plus `cfg` (the only one the model works with, or `null`) `edit` (the megapixels an edit needs, or `null` when the model cannot edit) and `framed` (it wants English; a short description is put in a longer sentence for it). |
| `DELETE /api/models/ID` | Removes it from the list. The file stays. |
| `PATCH /api/settings` | `{"modelDirs", "backends", "idleMinutes", "agents", "agentGuide", "autostart", "port", "pictures", "sounds", "mcp", "language", "updates", "cores"}`. `cores` is `"auto"`, `"performance"` or `"all"`: which processor cores the engines use, where there are two kinds. `language` is `"auto"`, `"en"` or `"it"`. `updates` looks for new versions once a day. `pictures` is `{"dir"}`, the folder for new pictures, or `null` for the usual one; `sounds` is the same for recordings. `mcp` turns `/mcp` on or off. `agents` is `{"opencode": {"on", "except"}, "dsh": …, "pi": …}`, where `except` lists the models an agent does not see. `autostart` is `null` in the state where it is not available, such as the command line. A new port applies after a restart. |

## Pictures and downloads

| Request | Body |
| --- | --- |
| `GET /api/draw/estimate?model=&size=` | `{"etaMs", "exact", "cold", "size"}`: how long a picture would take. `etaMs` is `null` until this computer has made one. With `edit=NAME` instead of `size`, and `fast=true` if wanted, how long an edit of that picture would. |
| `GET /api/folder?path=` | Whether pictures can be saved there. |
| `POST /api/draw` | `{"model", "prompt", "size", "negative_prompt", "seed", "dir", "edit"}`. `edit` is the name of a picture to change as the prompt says: the result is a new picture, linked to it by `edited_from` and `original` in its details, and `size` can be left out. With `"fast": true` the model reads a smaller copy of it: quicker, but fine detail can change. Only for models with `sizes.edit`. `dir` is a folder for this picture only. Starts one picture; follow `drawing` and `drawn` in the state. |
| `POST /api/draw/cancel` | Stops at the engine's next step. |
| `GET /api/pictures`, `GET /api/pictures/NAME` | The gallery, and one picture. |
| `POST /api/pictures?name=` | Brings a picture in, to be edited. The body is the PNG itself, with `Content-Type: image/png`. |
| `POST /api/pictures/delete` | `{"names"}`. The desktop app moves them to the bin. |
| `GET /api/hub/search?format=&q=&sort=&cursor=` | Models on Hugging Face, `gguf` or `basalt`. `sort` is `downloads`, `trendingScore`, `likes` or `lastModified`. |
| `GET /api/hub/readme?id=&rev=` | The repository's own description, as untrusted Markdown. |
| `GET /api/hub/repo?id=` | What a repository offers, with sizes. |
| `GET /api/hub/newer?id=&rev=` | The `.basalt` versions with parts that the installed Basalt does not know, and which parts. |
| `POST /api/hub/sets` | `{"id", "dir"}`: a ready-made image or voice model, every file included. The state lists them under `sets`. |
| `POST /api/hub/downloads` | `{"repo", "rev", "name", "projector", "dir"}` |
| `POST /api/hub/downloads/ID` | `{"action"}`: `pause`, `resume` or `cancel`. |

## Engines

| Request | Body |
| --- | --- |
| `GET /api/engines/ID` | Its versions with a package for this computer, newest first, with release notes; `best` is the one to take, `source` what building would need. |
| `POST /api/engines/ID` | `{"tag", "package"}` or `{"source": "SHA"}` to build that commit; `{}` takes the best. Installs or updates it, and answers at once: `job` in the state follows it, and `installedLast` says how it ended. |
| `POST /api/engines/cancel` | Stops that. What was installed before is untouched. |
| `POST /api/engines` | `{"repo", "like"}`. Adds an engine by its GitHub address and answers with its `id`. See [engines](backends.md#adding-one-from-github). |
| `POST /api/engines/check` | Looks for new versions. They appear as `update` beside each engine in the state. |
| `DELETE /api/engines/ID` | Removes what Quarry installed. A folder of yours is never touched. |

## Updating Quarry

`news` in the state is the version that is out, or null; `news.possible` says whether this copy can replace itself. `update` follows the work: `{"version", "status", "progress", "error"}`, where `status` is `downloading`, `ready` or `error`.

| Request | Body |
| --- | --- |
| `POST /api/update/check` | Looks for a new version now. |
| `POST /api/update` | Downloads that version, checks it and puts it in place. Answers at once. |
| `POST /api/update/cancel` | Stops the download. |
| `POST /api/update/restart` | `{"force"}`. Once `status` is `ready`: closes Quarry, unloading the model, and opens the new version. Refused with 409 while Quarry is at work, unless `force` is true. |

## Voices

| Request | Body |
| --- | --- |
| `POST /api/speak` | `{"text", "voice", "seed", "speed", "takes", "language", "model", "dir"}`; only `text` is required. Answers when done with `{"names", "files", "error", "note"}`. The same voice, text, seed and speed give the same recording; further takes use the seeds that follow. Speed 1 is the pace of the voice's own recording. |
| `POST /api/speak/cancel` | Finishes the take under way and drops it. Those before it stay. |
| `GET /api/sounds`, `GET /api/sounds/NAME` | The recordings with their details, and one recording. `info.words` holds the start and end of each word, in seconds, when an aligner is among the models. |
| `POST /api/sounds/delete` | `{"names"}`. The desktop app moves them to the bin. |
| `POST /api/voices/preview` | `{"description", "seed"}`. A WAV of a voice made from a description; its seed is in the `X-Seed` header. |
| `POST /api/voices` | `{"name", "description", "seed"}`. Keeps that voice. |
| `GET /api/voices/ID`, `DELETE /api/voices/ID` | Hear a saved voice, or remove it. |

The state lists saved voices in `voices`; a voice model has `speech` with its `languages`, the voices that come with Quarry in `builtin`, and `cues`. When `cues` is true the text can say how to act, in square brackets and in English: `[nervous] Who is there? [whispering] Nobody.` Directions are never read aloud, and models without `cues` do not see them. `speaking` is the job under way and `spoken` the last result.

## Tools for other models

`POST /mcp` is a [Model Context Protocol](https://modelcontextprotocol.io) server over Streamable HTTP, for protocol 2026-07-28 and, with the older handshake, 2025-03-26 to 2025-11-25. It lets any model, local or not, use the models in Quarry.

| Tool | Does |
| --- | --- |
| `quarry_check` | Says what is loaded, busy and free, and whether the caller is itself the loaded model. With `model` it judges that call and gives a pass for it. |
| `quarry_ask`, `quarry_draw`, `quarry_speak` | An answer, a picture, a recording. Each needs a pass. |

A pass is good for one call, to one model, within two minutes, and only while Quarry stays as it was. When it is spent everything is checked again. A call is refused if the model does not fit in memory, or if loading it would unload one that is answering. A caller says which model it is, but Quarry also notices when the loaded model asks for one of these tools in its own reply: a call that would unload the caller needs `unload_me: true`.

OpenCode is connected by the switch that shows it the models. For Claude Code: `claude mcp add --scope user --transport http quarry http://127.0.0.1:7411/mcp`.

`GET /agents.md` has the same calls explained for coding agents, with every option of every backend.
