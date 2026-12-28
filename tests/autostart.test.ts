import "./italian.ts";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { xdgAutostart } from "../src/core/autostart.ts";
import { tempHome } from "./helpers.ts";

test("avvio automatico: voce di sistema creata, letta, tolta e corretta se il programma si sposta", async (t) => {
  const dir = await tempHome(t), app = path.join(dir, "My $App 100%.AppImage"), file = path.join(dir, "autostart", "quarry.desktop");
  await fs.writeFile(app, "");
  const a = xdgAutostart(app, dir);
  assert.equal(await a.get(), false);
  await a.set(true);
  assert.equal(await a.get(), true);
  const text = await fs.readFile(file, "utf8");
  assert.match(text, /^Exec=".*My \\\\\$App 100%%\.AppImage" --hidden$/m);
  await fs.writeFile(file, `${text}Hidden=true\n`); // switched off in the desktop's own settings
  assert.equal(await a.get(), false);
  await a.set(true);
  // A second copy leaves a working entry alone, and takes over one that points nowhere.
  const other = xdgAutostart(path.join(dir, "new.AppImage"), dir);
  await other.get();
  assert.match(await fs.readFile(file, "utf8"), /My /);
  await fs.rm(app);
  assert.equal(await other.get(), true);
  assert.match(await fs.readFile(file, "utf8"), /new\.AppImage" --hidden/);
  await a.set(false); await a.set(false);
  assert.equal(await a.get(), false);
});
