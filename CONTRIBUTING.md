# Contributing

Needs Node.js 24 or newer.

```sh
npm install
npm install-scripts approve electron esbuild   # npm 12 and newer
npm run check && npm test
npm start            # the app
npm run headless     # the server alone, http://127.0.0.1:7411
```

Set `QUARRY_HOME` to a folder of your own to try things without touching your settings.

## What to keep in mind

- **Measured numbers only.** What an engine or the system does not report is shown as not available, never guessed.
- **Small.** No framework, two runtime libraries. Think twice before adding a third.
- **Calm.** Common choices in sight, the rest under **Advanced**.
- **The running model is precious.** Everything that can fail is checked before it is unloaded.

## Text

Write it in English inside ``t`...` ``, and add the Italian to [`src/core/it.ts`](src/core/it.ts). A test fails when one is missing. Labels of engine options are plain strings, translated the same way.

## Where things are

| Folder | |
| --- | --- |
| `src/core` | Everything but the window: models, engines, downloads, the API. No Electron here. |
| `src/core/backends` | One file for each engine. See [docs/backends.md](docs/backends.md). |
| `src/ui` | The interface, plain TypeScript. |
| `src/app` | The Electron window and tray. |
| `integrations/opencode` | The OpenCode plugin. |
| `tests` | They use stand-ins for engines and sites: no model and no network. |

A change needs a test and a line in [CHANGELOG.md](CHANGELOG.md).
