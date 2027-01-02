# Changelog

Versions follow [semantic versioning](https://semver.org): the first number changes when the API, the settings or a backend manifest stop working as before.

## 1.14.0 - 2027-01-02

**Quarry updates itself, when you say so**

- When a new version is out, the sidebar says so. Nothing is downloaded by itself.
- **Update** downloads it, checks it against the SHA-256 that GitHub publishes and puts it in place, without opening a browser. You can go on working.
- **Click here to restart** closes Quarry and opens the new version. If a model is answering, it asks first.
- **Settings** has a button to look for a new version now.
- It works for the Windows installer and the Linux AppImage. The unpacked archives, and copies in a folder that only an administrator can change, still lead to the download page.

This version has to be installed by hand, one last time.

## 1.13.0 - 2027-01-01

**Images and voice, on Windows as on Linux**

- **Images** and **Voice** are always in the sidebar. They used to appear only once a model had been added by hand, and nothing said how.
- Each walks you through its engine and a ready-made model: Z-Image Turbo for images, Ming 3.0 TTS or Drama 3 for voice. Quarry downloads every file, from several repositories if needed, and sets it up.

**Basalt files that did not work**

- A Basalt installed by Quarry was missing its Python environment and, on most computers, NVIDIA's cuBLAS: no model could start. Quarry now adds both. A copy installed before asks to be installed again.
- Some files are made for a Basalt newer than the one installed, or than any release. Quarry compares what is inside with what your Basalt knows, and says so beside the version before you download it, in the list of models, and when a load fails.
- For a Basalt in a folder of yours, Quarry says when a newer one is out. It does not touch it.

**New choices**

- **Processor cores**, in Settings, where there are fast (P) and efficient (E) ones: let the engine decide, P only, or both.
- The **KV** menu shows every format Basalt has. Those not meant for a model say *Not officially supported!* and can be chosen anyway, for forks and changed versions.

**Tell us**

- Comments, problems and ideas are welcome, in English or Italian: the README says where.

## 1.12.2 - 2026-12-28

- The project lives at `modsandmodels/quarry`: the app looks for new versions there.
- The README shows every page, and says how Quarry was made and what has not been tried yet.

## 1.12.1 - 2026-12-28

Corrections from a review of the whole app.

- Included voices work in the installed app: the engine could not read them there.
- Adding an engine from GitHub runs nothing of it, overwrites no file of yours, cannot change the page, and nothing its author wrote reaches the guide for coding agents.
- Cancelling an installation always keeps the version in use. A package that hangs or is killed when tried is refused.
- Cleaning up only deletes folders that Quarry made, never follows links, and never takes away an engine about to start.
- Building from the sources uses the very commit that was shown. Packages the graphics driver cannot run are not offered. Unpacking stops before it fills the disk.
- On Windows every connection is checked, whoever is signed in. On Linux a connection whose owner cannot be told is refused; programs using IPv6 sockets are no longer refused by mistake.
- A check by one agent during another's reply could stop Quarry.
- audio.cpp, left running when Quarry is killed, is stopped at the next start.
- Cancelling a recording still in the queue leaves the loaded model alone. Voices created together, or named like an included one, keep their own recording.
- On Windows the memory of AMD and Intel cards is read again before loading, and is not mistaken for that of an NVIDIA card.
- How much of Drama 3 stays in RAM can be chosen, under **Advanced**.
- The sidebar goes from what models do to what they need, with Settings at the bottom.
- The first start uses the system's language. Without a connection an engine can still be removed or pointed at a folder.

## 1.12.0 - 2026-12-28

The first version meant for everybody.

- Engines install in a click. Quarry picks the package for your graphics card, checks it, tries it, and only then switches to it. It says when a new version is out and what changed, updates in a click, and can go back.
- Add an engine from its GitHub address: a fork of one Quarry knows, or a new one that brings a `quarry.json`. A fork that publishes no packages is built from its sources.
- In English and Italian, following the system or as chosen in the settings.
- Three steps to start, when there is no model yet.
- Licences with conditions are pointed out before downloading a model, and a model's own licence is shown in its options.
- A notice when a new Quarry is out. Looking for updates can be turned off.
- Four voices come with Quarry, the same for every model. **Changed:** they replace those that only came with Ming (`UK_George` and the others).
- VRAM of Intel cards on Linux, and of AMD and Intel cards on Windows, as far as the system tells.
- On Windows, requests from other signed-in users are refused.
- In the window, "Backend" is now "Engines". The API keeps its names.

## 1.11.0 - 2026-12-28

- [Drama 3](https://huggingface.co/fishaudio/drama-3) in "Voce": it acts. Say how in square brackets, `[whispering]` or `[angry, shouting]`, where the delivery changes. It speaks Italian too. Its licence allows commercial use below USD 500,000 of yearly revenue: read it before using it.
- Directions are never read aloud: models that cannot act do not see them.
- A voice keeps its pace from one model to another: speed 1 is the pace of its own recording. For models that follow that recording, speed changes how fast they act instead of squeezing the finished audio.
- A model without voices of its own says so, and asks for one to be made first.

## 1.10.0 - 2026-12-28

- "Voce": texts read aloud with [audio.cpp](https://github.com/0xShug0/audio.cpp), a new optional backend. Made for Ming 3.0 TTS, whose licence allows commercial use. Voices come with the model or are made from a description, and saved ones sound the same in every recording; the same voice, text and seed give the same file.
- The voice can still change or drop a word now and then: listen before using a recording.
- Several takes at once, speed without a change of pitch, and the time of every word beside each recording when the Qwen3 aligner is among the models. The same timing warns when the voice seems to have skipped some words.
- Without the window: `POST /api/speak`, or `POST /v1/audio/speech` as with OpenAI.
- Quarry's models as tools for other models, over MCP at `/mcp`. Before every single call the caller must check the memory and whether it is itself the loaded model: without that check, which Quarry makes itself, no call goes through. OpenCode connects by itself; there is a switch in the settings.

## 1.9.0 - 2026-12-26

- "Richieste insieme" in a model's options: how many requests the engine answers at once, for agents that work side by side. Left as it is, every engine starts as before. It is not shown for models that Basalt or Strata only run one request at a time.
- On Basalt and llama.cpp each request can use the whole context, out of one shared space. On Strata each has its own.
- With several requests open, the window says how many, and the decode speed is the total the engine reports. Open requests include those the engine has not started yet.

## 1.8.0 - 2026-12-25

- "Veloce" beside an edit: the model reads a smaller copy of the picture, and takes about half the time on large ones. Fine detail can change, so it is off until asked for.

## 1.7.0 - 2026-12-25

- Open a picture in the gallery and say what to change. MiniMax-H3-Image does it by itself, with the files it already has. Each edit is a new version: the earlier ones stay as they are, and any of them can be edited again.
- The gallery shows one tile for each series, with the list of its versions on the picture.
- Pictures from outside can be brought into the gallery and edited.
- Edits come out at 4 megapixels or more, in the shape of the picture: below that the model leaves changes to the whole scene half done.

## 1.6.0 - 2026-12-25

- Each image model opens on the size last picked for it, also after a restart.

## 1.5.1 - 2026-12-25

- MiniMax-H3-Image is for English descriptions, and the window now says so. The Italian sentence added in 1.5.0 is gone: on harder subjects it failed about half the time.
- Short English descriptions are put inside a longer English sentence. In a test with the same seeds, 11 out of 12 were drawn as asked, against 5 without it.

## 1.5.0 - 2026-12-25

- Quarry recognises thirteen families of image models by their weights and offers the sizes their makers publish. A `.safetensors` that declares its own size is believed; for any other model the common sizes are offered, and the window says so.
- Sizes by hand, and a choice of which ones each model shows. Both are remembered for that model.
- An image model added by hand, or found in a folder, is no longer taken for a text model when Quarry recognises it.
- A size the engine would have rounded up is refused, with the closest one that works.
- The time a picture will take is shown before starting it, from size, steps and what this computer took before.
- Pictures can go to another folder, from now on or for the next one only. The gallery shows them all. If the folder is gone when the picture is ready, it is saved in the usual one.
- MiniMax-H3-Image draws what a short Italian description says: the text is put inside a longer Italian sentence before it reaches the model. The gallery keeps the original.
- CFG is no longer offered for models that work with one value only. With MiniMax-H3-Image any other gave "prompt encoding failed".

## 1.4.0 - 2026-12-25

- Thirteen picture sizes, up to 2048 x 2048 and 2560 x 1440, in three groups with their proportions.
- The time estimate for a size never used before starts from the closest one already measured.

## 1.3.0 - 2026-12-24

- Mistral Vibe is no longer among the agents. Settings saved with it still open. If it was on, delete `~/.vibe/config.d/quarry.toml`.

## 1.2.0 - 2026-12-24

- Mistral Vibe joins OpenCode, dsh and pi among the agents that can use Quarry's models.

## 1.1.0 - 2026-12-24

- The page for downloading models has a list with authors, sorting and live search, and a full card for each model: details, versions, how each compares with this computer's memory, and the description.
- Downloads are much faster on fast lines: Node's HTTP/2 client held them to a few MB/s.
- The download under way is shown on every page.
- New menus, and one-click sizes for the context.
- The guide for coding agents is always installed and no longer mentioned in the window.
- Fixed: parts of a page could stay empty after leaving it and coming back.

## 1.0.0 - 2026-12-24

First version.

- Runs local models with Basalt, llama.cpp, Strata and stable-diffusion.cpp, one at a time, behind one OpenAI-compatible address.
- Loads the model a message asks for, with progress and a time estimate, and unloads it when idle.
- Searches and downloads models from Hugging Face, with resume and checksum.
- Generates images with progress and a gallery.
- Connects OpenCode, dsh and pi, and installs a guide for coding agents.
- Starts with the computer, in the tray, without loading a model.
