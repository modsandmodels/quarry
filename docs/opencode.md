# OpenCode

## Models

Turn on **Settings → Agents → OpenCode**, and use **Choose the models** to pick what it sees. Quarry adds a `quarry` provider to `opencode.json` and keeps its model list current. With **Models as tools** on, it adds `quarry` to the MCP servers there too, in place of one of the same name. Turning OpenCode off takes both away. It changes nothing else, and saves the original once as `opencode.json.prima-di-quarry`.

Choose a Quarry model and send a message. That message loads the model, after unloading the previous one. Quarry must be running.

Quarry does not edit `opencode.jsonc` or a file with comments. Add this yourself:

```json
{
  "providers": {
    "quarry": {
      "name": "Quarry",
      "package": "@opencode/ai/providers/openai-compatible",
      "settings": { "baseURL": "http://127.0.0.1:7411/v1", "apiKey": "quarry", "headerTimeout": false },
      "models": { "MODEL_ID": { "name": "My model", "limit": { "context": 65536, "output": 16384 } } }
    }
  }
}
```

## Metrics in OpenCode Desktop

The plugin in [`integrations/opencode`](../integrations/opencode) adds a pill above the composer, shown for Quarry models, and a **Quarry** side panel (`/quarry`). In an installed Quarry it is in `resources/opencode-plugin`.

Add its folder to `opencode.json`, then approve it when OpenCode asks:

```json
{ "plugins": ["/path/to/integrations/opencode"] }
```

It needs OpenCode Desktop with plugin contract 1.22 or newer (checked with 2.6.7). OpenCode calls this plugin API experimental, so an update may require changes. If you changed Quarry's port, set the plugin's `port` option.
