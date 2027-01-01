import "./italian.ts";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { builtin } from "../src/core/backends/index.ts";
import { language, setLanguage, setSystemLocale, t, tr } from "../src/core/i18n.ts";
import { IT } from "../src/core/it.ts";
import { SETS } from "../src/core/sets.ts";
import { Store } from "../src/core/store.ts";
import { studio, tempHome } from "./helpers.ts";

const holes = (s: string) => [...s.matchAll(/\{\d+\}/g)].map((m) => m[0]).sort().join();

/** The keys of every t`...` in a source, templates inside templates included. */
export function keys(src: string): string[] {
  const out: string[] = [];
  const read = (at: number, mine: boolean): number => { // from just after a backtick to just after its end
    let key = "", n = 0;
    for (; src[at] !== "`"; at++) {
      if (src[at] === "\\") { key += JSON.parse(`"${src[at + 1] === "`" ? "`" : `\\${src[at + 1]}`}"`); at++; continue; }
      if (src[at] === "$" && src[at + 1] === "{") {
        key += `{${n++}}`;
        let depth = 1;
        for (at += 2; ; at++) {
          if (src[at] === "`") { at = read(at + 1, tagged(at)) - 1; continue; }
          if (src[at] === '"' || src[at] === "'") { const q = src[at]; for (at++; src[at] !== q; at++) if (src[at] === "\\") at++; continue; }
          if (src[at] === "{") depth++;
          if (src[at] === "}" && --depth === 0) break;
        }
        continue;
      }
      key += src[at];
    }
    if (mine) out.push(key);
    return at + 1;
  };
  const tagged = (at: number) => src[at - 1] === "t" && !/[\w$.]/.test(src[at - 2] ?? "");
  for (const m of src.matchAll(/(?<![\w$.])t`/g)) read(m.index + 2, true);
  return [...new Set(out)];
}

test("lingue: ogni testo del codice ha la sua traduzione, con gli stessi valori", async () => {
  const root = path.join(import.meta.dirname, "..", "src"), files = (await fs.readdir(root, { recursive: true })).filter((f) => f.endsWith(".ts") && !/i18n|[\\/]it\.ts$/.test(f));
  const used = new Set<string>();
  for (const f of files) for (const k of keys(await fs.readFile(path.join(root, f), "utf8"))) used.add(k);
  for (const b of builtin) for (const s of [b.description, ...b.options.flatMap((o) => [o.label, o.help ?? ""])]) if (s) used.add(s);
  for (const x of SETS) used.add(x.about);
  const voices = path.join(root, "..", "assets", "voices");
  for (const f of await fs.readdir(voices)) if (f.endsWith(".json")) used.add(JSON.parse(await fs.readFile(path.join(voices, f), "utf8")).name);
  assert.ok(used.size > 400, String(used.size));
  // Names and measures are the same in both languages.
  const same = /^(?:[\s·{}\d%/]|GiB|MiB|VRAM|RAM|KV|GPU|CFG|VAE|Text encoder|Suffix draft)*$/;
  assert.deepEqual([...used].filter((k) => !Object.hasOwn(IT, k) && !same.test(k)), [], "testi senza traduzione in src/core/it.ts");
  for (const [en, it] of Object.entries(IT)) assert.equal(holes(it), holes(en), en);
});

test("lingue: si cambia dalle impostazioni, pagina e messaggi compresi", async (ctx) => {
  assert.equal(t`Folder not found: ${"{0}"}`, "Cartella non trovata: {0}");
  const s = await studio(ctx, {}), lang = async (v: string) => s.call("/api/settings", { language: v }, "PATCH");
  assert.equal((await s.call("/api/nulla")).json.error.message, "Percorso inesistente.");
  const r = await lang("en");
  assert.deepEqual([r.json.language, r.json.settings.language], ["en", "en"]);
  assert.equal((await s.call("/api/nulla")).json.error.message, "No such path.");
  assert.equal(r.json.backends.find((b: any) => b.id === "llama.cpp").options.find((o: any) => o.key === "threads").label, "CPU threads");
  assert.equal((await lang("fr")).status, 400);
  assert.equal((await lang("auto")).json.language, "it");
  assert.equal(tr("CPU threads"), "Thread CPU");
  setLanguage("auto"); assert.equal(language(), "it");
});

test("lingue: al primo avvio vale quella del sistema; una scelta che non esiste è rifiutata", async (ctx) => {
  const s = await studio(ctx, {}), fresh = await tempHome(ctx), was = language();
  assert.equal((await s.call("/api/settings", { language: ["it"] }, "PATCH")).status, 400);
  ctx.after(() => { setSystemLocale("it-IT"); setLanguage(was); });
  setLanguage("it"); setSystemLocale("en-US");
  await new Store(fresh).load();
  assert.equal(language(), "en");
});
