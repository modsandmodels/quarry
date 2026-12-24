# Backends

| Backend | Models | Notes |
| --- | --- | --- |
| llama.cpp | `.gguf` | Reports speeds. It has no expert hit figure. |
| Basalt | `.basalt` | NVIDIA Blackwell. Reports speeds and expert placement. |
| Strata | `strata-*.json` | Install from source and run its setup, which writes one such file per model. |
| stable-diffusion.cpp | added by hand | Optional, for images. |

## Add one with a JSON file

Put a file in the `backends` folder of the Quarry settings (`~/.config/quarry/backends` or `%APPDATA%\Quarry\backends`), then press **Aggiorna**. The engine must offer an OpenAI-compatible HTTP server.

```json
{
  "id": "my-engine",
  "name": "My Engine",
  "executable": "my-engine-server",
  "versionArgs": ["--version"],
  "extensions": [".gguf"],
  "args": ["--model", "{model}", "--alias", "{id}", "--port", "{port}", "--ctx", "{context}", "--kv", "{kv}"],
  "options": [{ "key": "kv", "label": "KV", "type": "select", "default": "int8", "choices": ["int8", "fp16"], "basic": true }],
  "health": "/health",
  "metrics": "timings",
  "overflowsToDisk": false
}
```

| Field | Meaning |
| --- | --- |
| `executable` | Its name, without `.exe`. Looked up in the chosen folder, its `bin` and `build/bin`. Without a chosen folder, in `PATH`. |
| `args` | `{model}`, `{id}`, `{port}` and any option key are filled in. `{port}` is required. No shell is involved. |
| `options` | Shown in the model's options, under **Avanzate** unless `"basic": true`. Types: `number`, `text`, `select`, `switch`, `path`. |
| `health` | A path that answers 200 once the model is ready. Without it, `/health` is read and `loaded: false` or `loading: true` mean not yet. |
| `metrics` | `timings` for a llama.cpp style `timings` object in replies, `tiered` for the JSON `/metrics` of Basalt and Strata. Leave it out for none. |
| `overflowsToDisk` | `true` if it can run a model larger than free memory. Otherwise Quarry refuses to load one. |
| `env` | Extra environment variables. |

This file names a program that Quarry will run. Use only files you trust.

## Add one in code

Implement `Backend` from [`src/core/types.ts`](../src/core/types.ts) in `src/core/backends/`, and add it to `index.ts`. `llamacpp.ts` is a short example. `launch` returns a command and its arguments, `health` says when it is ready, and `readMetrics` returns only what the engine measured. The interface, API and OpenCode need no change.
