# Engines

The code calls them backends.

| Engine | Models | Notes |
| --- | --- | --- |
| llama.cpp | `.gguf` | Reports speeds. It has no expert hit figure. |
| Basalt | `.basalt` | NVIDIA Blackwell. Reports speeds and expert placement. |
| Strata | `strata-*.json` | Install from source and run its setup, which writes one such file per model. |
| stable-diffusion.cpp | added by hand | Optional, for images. |
| audio.cpp | `.gguf` of its own kind | Optional, for speech: Drama 3 and Ming 3.0 TTS. |

## Installing and updating

In **Engines**, Quarry installs all of these but Strata from their GitHub releases. It picks the package for your system and graphics card, checks it against the SHA-256 that GitHub publishes, unpacks it in a folder of its own and starts it once. Only then does it replace the one in use. Older versions stay on the list, to go back to.

Basalt needs two things its packages leave out, and Quarry adds them: its Python environment, made by [uv](https://docs.astral.sh/uv/), and NVIDIA's cuBLAS. Each is downloaded from who publishes it, only when your computer does not have it, and kept for the next versions.

An engine you installed yourself keeps working: choose its folder. Quarry never changes that folder. For Basalt it says when a newer version is out.

Files go in `~/.local/share/quarry/engines` (Linux) or `%LOCALAPPDATA%\Quarry\engines` (Windows).

## Files an engine cannot read yet

New kinds of quantization often come out before the engine that reads them. Quarry compares the parts of a `.basalt` with those the installed Basalt knows, and says so beside the version, before you download it. It is a warning, not a block: a copy changed to read them is recognised by itself.

In the same way the **KV** menu shows every format. Those that the makers of Basalt do not list for a model say *Not officially supported!*, and can still be chosen.

## Processor cores

On processors with fast (P) and efficient (E) cores, **Settings** lets you choose which ones the engines use. Basalt gets `--pool-affinity`, llama.cpp `--threads` and `--cpu-mask`, stable-diffusion.cpp `--threads`. audio.cpp has no such option. The setting does not appear where all cores are alike. AMD processors with compact cores are not told apart yet.

## Adding one from GitHub

**Add from GitHub** takes the address of a repository.

- **A copy of llama.cpp, Basalt, stable-diffusion.cpp or audio.cpp** works like the original, with the same options. When the name does not give it away, say which one it is.
- **A copy that publishes no packages** is built on your computer: llama.cpp and stable-diffusion.cpp only. This needs git, cmake and a C++ compiler, plus the CUDA toolkit or the Vulkan tools to use the graphics card. Its news are the latest commits.
- **A new engine** needs a `quarry.json` at the top of its repository, with the fields below. `id` and `repo` are Quarry's to decide, and `executable` only counts inside the installed package. Packages are recognised by name: say the system (`linux`, `win`, `macos`), the processor (`x64`, `arm64`) and what it runs on (`cuda-13.5`, `vulkan`, `cpu`), as in `my-engine-1.2-linux-x64-vulkan.tar.gz`.

## Describing one in a JSON file

Put a file in the `backends` folder of the Quarry settings (`~/.config/quarry/backends` or `%APPDATA%\Quarry\backends`), then press **Refresh** in **Models**. The engine must offer an OpenAI-compatible HTTP server.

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
| `options` | Shown in the model's options, under **Advanced** unless `"basic": true`. Types: `number`, `text`, `select`, `switch`, `path`. |
| `versionArgs` | How to ask its version. An engine installed from GitHub must also answer `--version`, with anything, within 30 seconds. |
| `health` | A path that answers 200 once the model is ready. Without it, `/health` is read and `loaded: false` or `loading: true` mean not yet. |
| `metrics` | `timings` for a llama.cpp style `timings` object in replies, `tiered` for the JSON `/metrics` of Basalt and Strata. Leave it out for none. |
| `overflowsToDisk` | `true` if it can run a model larger than free memory. Otherwise Quarry refuses to load one. |
| `env` | Extra environment variables. |
| `repo` | `owner/name` on GitHub, to install and update it from its releases. |
| `like` | `llama.cpp`, `basalt`, `stable-diffusion.cpp` or `audio.cpp`: works like that one. Only `id`, `name`, `description` and `repo` count then. |

This file names a program that Quarry will run. Use only files you trust.

## Adding one in code

Implement `Backend` from [`src/core/types.ts`](../src/core/types.ts) in `src/core/backends/`, and add it to `index.ts`. `llamacpp.ts` is a short example. `launch` returns a command and its arguments, `health` says when it is ready, and `readMetrics` returns only what the engine measured. The interface, API and OpenCode need no change.
