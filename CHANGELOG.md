# Changelog

Versions follow [semantic versioning](https://semver.org): the first number changes when the API, the settings or a backend manifest stop working as before.

## 1.0.0 - 2026-12-24

First version.

- Runs local models with Basalt, llama.cpp, Strata and stable-diffusion.cpp, one at a time, behind one OpenAI-compatible address.
- Loads the model a message asks for, with progress and a time estimate, and unloads it when idle.
- Searches and downloads models from Hugging Face, with resume and checksum.
- Generates images with progress and a gallery.
- Connects OpenCode, dsh and pi, and installs a guide for coding agents.
- Starts with the computer, in the tray, without loading a model.
