# Quarry

Run and switch local language models from one small desktop app, with any engine, on Linux and Windows.

- **Pick a model anywhere.** Quarry serves one OpenAI-compatible address. The first message to a model loads it and unloads the previous one.
- **Bring your own engine.** [llama.cpp](https://github.com/ggml-org/llama.cpp), [Basalt](https://github.com/jesdga95/basalt), [Strata](https://github.com/Niko1221/Strata), [stable-diffusion.cpp](https://github.com/leejet/stable-diffusion.cpp) and [audio.cpp](https://github.com/0xShug0/audio.cpp) are optional. A new one is [one JSON file](docs/backends.md).
- **Measured numbers only.** Prompt and decode speed, expert hits, VRAM and RAM come from the engine and the system. What an engine does not report is shown as not available.
- **Download from Hugging Face.** Search, choose a version, pause and resume. Every file is checked against its SHA-256.
- **Coding agents.** One table decides which models OpenCode, [dsh](https://github.com/deepseek-ai/deepseek-harness) and [pi](https://github.com/earendil-works/pi) see. An optional [skill](docs/api.md#pictures-and-downloads) teaches agents to manage Quarry themselves.
- **Images.** Progress with a time estimate, and a gallery where pictures can be edited, every version kept.
- **Voices.** Texts read aloud, with voices made from a description that stay the same from one recording to the next, and directions such as `[whispering]` for models that can act.
- **Models as tools.** An [MCP server](docs/api.md#tools-for-other-models) lets other models use yours, after checking memory and what is loaded every time.
- **OpenCode built in.** Your models appear in [OpenCode](docs/opencode.md), with live metrics in OpenCode Desktop.

The interface is in Italian.

## Start

1. Install one engine and open Quarry.
2. In **Backend**, choose the folder where the engine is installed. An engine already on `PATH` is found by itself.
3. In **Modelli**, choose the folder with your `.gguf` or `.basalt` files.
4. Press **Carica**, or send a message:

```sh
curl http://127.0.0.1:7411/v1/chat/completions -H "Content-Type: application/json" \
  -d '{"model":"MODEL_ID","messages":[{"role":"user","content":"Hello"}]}'
```

Closing the window leaves Quarry in the tray, so other programs keep working. Quitting from the tray unloads the model. `quarry --hidden` starts in the tray only.

**Impostazioni** can start Quarry with the computer (in the tray, with no model loaded) and unload a model after some time without requests.

## Good to know

- One model is loaded at a time. Requests for another model wait for the running ones, then swap.
- Quarry checks the file, the engine and the settings before it unloads the current model, and free memory before it loads the next.
- The server listens on `127.0.0.1` only and refuses requests from websites. On Linux it also refuses other users of the same computer. Windows gives no simple way to tell them apart: there, do not run Quarry on a computer you share while others are signed in.
- Settings are in `~/.config/quarry` (Linux) or `%APPDATA%\Quarry` (Windows).

## Develop

Needs Node.js 24 or newer.

```sh
npm install
npm install-scripts approve electron esbuild   # npm 12 and newer
npm test
npm start
npm run dist:linux    # AppImage and tar.gz in release/
scripts/install-linux.sh   # menu entry and icon for the AppImage
npm run dist:win      # installer and zip; on Linux this needs Wine
```

[Changelog](CHANGELOG.md) · [API](docs/api.md) · [Backends](docs/backends.md) · [OpenCode](docs/opencode.md)

## License

[MIT](LICENSE)
