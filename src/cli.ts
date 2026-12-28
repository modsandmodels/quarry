/** Quarry without a window: `quarry --headless` or `node dist/cli.mjs`. */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Quarry } from "./core/quarry.ts";
import { createServer, listen } from "./core/server.ts";
import { configHome, run } from "./core/util.ts";
import { t } from "./core/i18n.ts";

const q = new Quarry(configHome());
await q.store.load();
for (const [name, shelf] of process.platform === "linux" ? [["PICTURES", q.gallery], ["MUSIC", q.sounds]] as const : []) {
  const dir = await run("xdg-user-dir", [name]);
  if (dir && path.isAbsolute(dir)) shelf.dir = path.join(dir, "Quarry");
}
q.voices.shipped = path.join(path.dirname(fileURLToPath(import.meta.url)), "voices");
const server = createServer(q, { uiDir: path.join(path.dirname(fileURLToPath(import.meta.url)), "ui") });
let port: number;
// Take the port first: a second copy must not touch the first one's engine.
try { q.port = port = await listen(server, q.store.config.port); } catch (e) { console.error((e as Error).message); process.exit(1); }
await q.start();
console.log(t`Quarry is listening on http://127.0.0.1:${port}`);
let closing = false;
const stop = async () => { if (closing) return; closing = true; server.closeAllConnections(); server.close(); await q.close(); process.exit(0); };
for (const s of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(s, () => void stop());
