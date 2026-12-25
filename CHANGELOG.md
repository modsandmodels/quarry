# Changelog

Versions follow [semantic versioning](https://semver.org): the first number changes when the API, the settings or a backend manifest stop working as before.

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
