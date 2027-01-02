# Quarry

Run and switch local AI models from one small desktop app, with any engine, on Linux and Windows. In English and Italian.

> **Written with AI, shaped by daily use.** The code is written by AI. What it does, and what gets fixed, comes from using it every day. [How it was made](#how-it-was-made) says what that means for you.
>
> **Used every day on Linux only.** On Windows, automatic trials install the engines and make a text, a picture and a recording for real, on a computer without a graphics card. If you use it there, [tell us how it goes](#tell-us).

![The Models page: three models, each with its engine, size and context](docs/images/models.jpg)

## What it does

### Models, one address

Quarry serves one OpenAI-compatible address. The first message to a model loads it and unloads the previous one, so you change model from the program you are already using. Prompt and decode speed, expert hits, VRAM and RAM come from the engine and the system: what an engine does not report is shown as not available, never guessed.

### Any engine, kept up to date

[llama.cpp](https://github.com/ggml-org/llama.cpp), [Basalt](https://github.com/jesdga95/basalt), [stable-diffusion.cpp](https://github.com/leejet/stable-diffusion.cpp) and [audio.cpp](https://github.com/0xShug0/audio.cpp) install in a click, with the package that suits your graphics card and everything else they need. [Strata](https://github.com/Niko1221/Strata) works too, after its own setup. Paste a GitHub address to add a fork, or [a new engine](docs/backends.md#adding-one-from-github). Read what changed before each update, and go back if you need to.

![The Engines page: llama.cpp is installed, the others are one click away](docs/images/engines.jpg)

### Models from Hugging Face

Search, see which versions fit in your memory, pause and resume. Every file is checked against its SHA-256, licences with conditions are pointed out, and so are files that your engine is too old to read.

![The Get models page: a search, and the versions of one model with what fits in VRAM](docs/images/get-models.jpg)

### Images

Download a ready-made model with all its files, or add your own. Progress with a time estimate, and a gallery where pictures can be edited, every version kept.

![The Images page: the prompt, the time it will take, and a gallery of three pictures](docs/images/images.jpg)

### Voices

Texts read aloud, with a small model or a big one that Quarry sets up for you, and voices made from a description that stay the same from one recording to the next. Models that can act follow directions such as `[whispering]`. Four voices are included.

![The Voice page: text, voice, language and speed, with the recordings below](docs/images/voice.jpg)

### For your agents

- One table decides which models [OpenCode](docs/opencode.md), [dsh](https://github.com/deepseek-ai/deepseek-harness) and [pi](https://github.com/earendil-works/pi) see. OpenCode Desktop also shows live metrics.
- An [MCP server](docs/api.md#tools-for-other-models) lets other models use yours, after checking memory and what is loaded every time.
- A [skill](docs/api.md#pictures-and-downloads) teaches coding agents to manage Quarry themselves. It is installed by default, and [can be turned off](docs/api.md).

## Start

Download the latest version from [Releases](https://github.com/modsandmodels/quarry/releases): the installer for Windows, the AppImage for Linux. Quarry then walks you through an engine, a folder and a first model.

On Windows the installer is not signed, so SmartScreen warns about it: check the file against `SHA256SUMS.txt`, then choose **More info** and **Run anyway**. On Linux make the AppImage executable first.

After that Quarry updates itself when you say so: it tells you that a version is out, one click downloads and checks it, another restarts. The unpacked archives (`.zip`, `.tar.gz`) are updated by hand.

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

## How it was made

Quarry started as a tool for one person's computer, to switch between large local models without editing scripts, and is used there every day. It is young: the first version is from December 2026.

- **The code is written by AI**, almost all of it by Claude. A person decides what it should do, uses it, and sends back what does not work. Do not assume that somebody has read every line.
- **Checks.** Over a hundred automatic tests run on Linux and on Windows, with stand-ins for the engines. Before a release, [real engines and models](.github/workflows/real.yml) are tried on clean computers of both kinds. Other AI models reviewed the code, and what they found was verified before fixing it. The [changelog](CHANGELOG.md) tells what was wrong.
- **Used for real:** on one Linux computer with an NVIDIA card, with Basalt, stable-diffusion.cpp and audio.cpp.
- **Not tried by hand yet:** AMD and Intel cards; Windows, graphics cards there included; processors with P and E cores; building a real fork from its sources. macOS has no package.

## Tell us

**Comments and ideas are welcome, in English or Italian.** You do not need to write code.

- Something does not work, or works badly: [report it](https://github.com/modsandmodels/quarry/issues/new?template=bug.yml).
- You would change or add something: [suggest it](https://github.com/modsandmodels/quarry/issues/new?template=idea.yml).
- You use it on Windows, or with an AMD or Intel card: [tell us how it went](https://github.com/modsandmodels/quarry/issues/new?template=comment.yml), even if all went well.
- You have already changed it: open a pull request. [CONTRIBUTING.md](CONTRIBUTING.md) says how.

## Develop

See [CONTRIBUTING.md](CONTRIBUTING.md). To build the packages: `npm run dist:linux`, or `npm run dist:win` (on Linux this needs Wine). `scripts/install-linux.sh` adds the AppImage to the menu.

[Changelog](CHANGELOG.md) · [API](docs/api.md) · [Engines](docs/backends.md) · [OpenCode](docs/opencode.md)

## License

[MIT](LICENSE). See also [third-party software](THIRD_PARTY.md) and [security](SECURITY.md).
