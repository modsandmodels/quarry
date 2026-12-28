# Quarry

Run and switch local language models from one small desktop app, with any engine, on Linux and Windows.

![The Engines page: llama.cpp is installed, the others are one click away](docs/images/engines.jpg)

- **Pick a model anywhere.** Quarry serves one OpenAI-compatible address. The first message to a model loads it and unloads the previous one.
- **Any engine, kept up to date.** [llama.cpp](https://github.com/ggml-org/llama.cpp), [Basalt](https://github.com/jesdga95/basalt), [stable-diffusion.cpp](https://github.com/leejet/stable-diffusion.cpp) and [audio.cpp](https://github.com/0xShug0/audio.cpp) install in a click, with the package that suits your graphics card. [Strata](https://github.com/Niko1221/Strata) works too. Paste a GitHub address to add a fork, or [a new engine](docs/backends.md#adding-one-from-github), and read what changed before each update.
- **Measured numbers only.** Prompt and decode speed, expert hits, VRAM and RAM come from the engine and the system. What an engine does not report is shown as not available.
- **Download from Hugging Face.** Search, choose a version, pause and resume. Every file is checked against its SHA-256, and licences with conditions are pointed out.
- **Coding agents.** One table decides which models OpenCode, [dsh](https://github.com/deepseek-ai/deepseek-harness) and [pi](https://github.com/earendil-works/pi) see. An optional [skill](docs/api.md#pictures-and-downloads) teaches agents to manage Quarry themselves.
- **Images.** Progress with a time estimate, and a gallery where pictures can be edited, every version kept.
- **Voices.** Texts read aloud, with voices made from a description that stay the same from one recording to the next, and directions such as `[whispering]` for models that can act.
- **Models as tools.** An [MCP server](docs/api.md#tools-for-other-models) lets other models use yours, after checking memory and what is loaded every time.
- **OpenCode built in.** Your models appear in [OpenCode](docs/opencode.md), with live metrics in OpenCode Desktop.

In English and Italian.

## Start

Download the latest version from [Releases](https://github.com/modsandmodels/quarry/releases): the installer for Windows, the AppImage for Linux. Quarry then walks you through an engine, a folder and a first model.

On Windows the installer is not signed, so SmartScreen warns about it: check the file against `SHA256SUMS.txt`, then choose **More info** and **Run anyway**. On Linux make the AppImage executable first.

Then send a message from any program that speaks OpenAI's language:

```sh
curl http://127.0.0.1:7411/v1/chat/completions -H "Content-Type: application/json" \
  -d '{"model":"MODEL_ID","messages":[{"role":"user","content":"Hello"}]}'
```

Closing the window leaves Quarry in the tray, so other programs keep working. Quitting from the tray unloads the model. `quarry --hidden` starts in the tray only.

**Settings** can start Quarry with the computer (in the tray, with no model loaded) and unload a model after some time without requests.

## Good to know

- One model is loaded at a time. Requests for another model wait for the running ones, then swap.
- Quarry checks the file, the engine and the settings before it unloads the current model, and free memory before it loads the next.
- The server listens on `127.0.0.1` only and refuses requests from websites. It also refuses other users of the same computer, on Linux and on Windows.
- VRAM is read on NVIDIA and AMD cards, and on Intel cards as far as the system tells. On Windows, with several AMD or Intel cards, only the total is known.
- Quarry goes online only to look for new versions on GitHub, once a day, which you can turn off, and when you search for models, open or add an engine, sign in to Hugging Face or download. Nothing you write to a model leaves your computer.
- Settings are in `~/.config/quarry` (Linux) or `%APPDATA%\Quarry` (Windows).

## Develop

See [CONTRIBUTING.md](CONTRIBUTING.md). To build the packages: `npm run dist:linux`, or `npm run dist:win` (on Linux this needs Wine). `scripts/install-linux.sh` adds the AppImage to the menu.

[Changelog](CHANGELOG.md) · [API](docs/api.md) · [Engines](docs/backends.md) · [OpenCode](docs/opencode.md)

## License

[MIT](LICENSE). See also [third-party software](THIRD_PARTY.md) and [security](SECURITY.md).
