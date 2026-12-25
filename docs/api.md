# Local API

Base address: `http://127.0.0.1:7411`. Requests must come from this computer (on Linux, from the same user), and a browser page only from Quarry itself. Changes under `/api` need `Content-Type: application/json`. Errors are `{"error":{"message","type","code"}}`.

## Models

| Request | Does |
| --- | --- |
| `GET /v1/models` | Lists models that are complete and whose engine is installed. `status.value` is `loaded` or `unloaded`. |
| `POST /v1/chat/completions`, `/v1/completions`, `/v1/messages`, `/v1/responses`, `/v1/embeddings` | Loads the request's `model` if needed, then passes the request to its engine. The engine decides which of these it supports. |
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
| `PATCH /api/settings` | `{"modelDirs", "backends", "idleMinutes", "agents", "agentGuide", "autostart", "port", "pictures"}`. `pictures` is `{"dir"}`, the folder for new pictures, or `null` for the usual one. `agents` is `{"opencode": {"on", "except"}, "dsh": …, "pi": …}`, where `except` lists the models an agent does not see. `autostart` is `null` in the state where it is not available, such as the command line. A new port applies after a restart. |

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
| `POST /api/hub/downloads` | `{"repo", "rev", "name", "projector", "dir"}` |
| `POST /api/hub/downloads/ID` | `{"action"}`: `pause`, `resume` or `cancel`. |

`GET /agents.md` has the same calls explained for coding agents, with every option of every backend.
