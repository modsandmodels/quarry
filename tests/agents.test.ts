import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { parse } from "yaml";
import { editDsh } from "../src/core/agents.ts";
import { Store } from "../src/core/store.ts";
import { studio, tempHome } from "./helpers.ts";

const PATCH = `# i miei appunti
- id: llm-pi-ai
  config:
    providers:
      mio: # non toccare
        api: openai-completions
        baseURL: http://127.0.0.1:8080/v1
        defaultInput: [ text, image ]
        models:
          - id: uno
            contextWindow: 524288

- id: web
  name: "@deepseek-ai/dsh-web"
  config:
    searchProvider: ddg
`;

test("dsh: cambia solo il provider di Quarry, commenti e forma restano", () => {
  const p = { api: "openai-completions", models: [{ id: "a", input: ["text"] }] }, out = editDsh(PATCH, p);
  for (const line of PATCH.split("\n")) assert.ok(out.includes(line), line);
  assert.deepEqual(parse(out)[0].config.providers, { ...parse(PATCH)[0].config.providers, quarry: p });
  assert.equal(editDsh(out, p), out);
  assert.equal(editDsh(out, null), PATCH);
  for (const empty of ["", "# solo un commento\n", "[]\n"]) { const made = editDsh(empty, p); assert.deepEqual(parse(made), [{ id: "llm-pi-ai", config: { providers: { quarry: p } } }]); assert.deepEqual(parse(editDsh(made, null)) ?? [], []); }
  assert.match(editDsh("# modello\n[]\n", p), /^# modello\n- id: llm-pi-ai\n  config:\n/);
  assert.deepEqual(parse(editDsh("- id: llm-pi-ai\n", p))[0].config.providers.quarry, p);
  for (const bad of ["a: [", "chiave: valore\n", "- id: llm-pi-ai\n  config: 3\n"]) assert.throws(() => editDsh(bad, p), /non lo modifica/, bad);
  assert.equal(editDsh(PATCH, null), PATCH);
});

test("agenti: ciascuno vede i modelli scelti, spegnere toglie solo Quarry, un rifiuto si dice", async (t) => {
  const home = await tempHome(t), env = { ...process.env };
  t.after(() => { for (const k of ["QUARRY_AGENTS_HOME", "QUARRY_OPENCODE_DIR", "DSH_HOME", "PI_CODING_AGENT_DIR", "VIBE_HOME"]) if (env[k] === undefined) delete process.env[k]; else process.env[k] = env[k]; });
  delete process.env.DSH_HOME; delete process.env.PI_CODING_AGENT_DIR; delete process.env.VIBE_HOME;
  process.env.QUARRY_AGENTS_HOME = home; process.env.QUARRY_OPENCODE_DIR = path.join(home, "oc");
  const dsh = path.join(home, ".dsh", "profiles", "web", "cordis.patch.yml"), pi = path.join(home, ".pi", "agent", "models.json"), oc = path.join(home, "oc", "opencode.json");
  for (const f of [dsh, pi, oc]) await fs.mkdir(path.dirname(f), { recursive: true });
  await fs.writeFile(dsh, PATCH, { mode: 0o600 });
  await fs.writeFile(pi, JSON.stringify({ providers: { ollama: { baseUrl: "x" } } }));
  const s = await studio(t, { a: {}, b: {} }), set = (agents: object) => s.call("/api/settings", { agents }, "PATCH");
  const r = await set({ opencode: { on: true, except: ["b"] }, dsh: { on: true, except: ["a"] }, pi: { on: true } });
  assert.deepEqual(r.json.agents.filter((a: any) => a.id !== "vibe").map((a: any) => [a.id, a.found, a.on, a.error]), [["opencode", true, true, null], ["dsh", true, true, null], ["pi", true, true, null]]);
  const seen = async () => [Object.keys(JSON.parse(await fs.readFile(oc, "utf8")).providers?.quarry?.models ?? {}), (parse(await fs.readFile(dsh, "utf8"))[0].config.providers.quarry?.models ?? []).map((m: any) => m.id), (JSON.parse(await fs.readFile(pi, "utf8")).providers.quarry?.models ?? []).map((m: any) => m.id)];
  assert.deepEqual(await seen(), [["a"], ["b"], ["a", "b"]]);
  // A new model joins by itself.
  await fs.writeFile(path.join(s.dir, "c.fake"), "{}");
  await s.call("/api/models", { path: path.join(s.dir, "c.fake") });
  assert.deepEqual(await seen(), [["a", "c"], ["b", "c"], ["a", "b", "c"]]);
  await set({ opencode: { on: false }, dsh: { on: false }, pi: { on: false } });
  assert.equal(await fs.readFile(dsh, "utf8"), PATCH);
  assert.deepEqual(JSON.parse(await fs.readFile(pi, "utf8")).providers, { ollama: { baseUrl: "x" } });
  assert.deepEqual((await seen())[0], []);
  await fs.writeFile(pi, "{ // appunti\n}");
  const no = await set({ pi: { on: true } });
  assert.deepEqual([no.status, s.q.store.config.agents.pi.on, await fs.readFile(pi, "utf8")], [409, false, "{ // appunti\n}"]);
  for (const bad of [{ altro: { on: true } }, { dsh: { on: "sì" } }, { dsh: { except: "a" } }, []]) assert.equal((await set(bad)).status, 400);
});

test("Vibe: un file solo di Quarry, accanto alle impostazioni dell'utente", async (t) => {
  const home = await tempHome(t), old = process.env.VIBE_HOME;
  t.after(() => { if (old === undefined) delete process.env.VIBE_HOME; else process.env.VIBE_HOME = old; });
  process.env.VIBE_HOME = home;
  await fs.writeFile(path.join(home, "config.toml"), "# mio\n");
  const s = await studio(t, { uno: {}, "mistral-x": {} }), set = (vibe: object) => s.call("/api/settings", { agents: { vibe } }, "PATCH"), file = path.join(home, "config.d", "quarry.toml");
  assert.equal((await set({ on: true })).status, 200);
  const text = await fs.readFile(file, "utf8");
  assert.match(text, /^active_model = "quarry\/mistral-x"$/m);
  assert.deepEqual([...text.matchAll(/^name = "(.+)"$/gm)].map((m) => m[1]).sort(), ["mistral-x", "quarry", "uno"]);
  await s.call("/api/models/uno", { name: 'Con "virgolette" \\ e\naltro' }, "PATCH");
  assert.ok((await fs.readFile(file, "utf8")).includes('display_name = "Con \\"virgolette\\" \\\\ e\\naltro"'));
  await set({ except: ["uno"] });
  assert.ok(!(await fs.readFile(file, "utf8")).includes('"uno"'));
  await set({ on: false });
  assert.deepEqual(await fs.readdir(home), ["config.toml"]);
  await fs.mkdir(path.dirname(file)); await fs.writeFile(file, "mio = 1");
  assert.equal((await set({ on: true })).status, 409);
  assert.equal(await fs.readFile(file, "utf8"), "mio = 1");
});

test("guida per gli agenti: installata, completa, mai sopra quella di un altro", async (t) => {
  const home = await tempHome(t), old = process.env.QUARRY_AGENTS_HOME;
  t.after(() => { if (old === undefined) delete process.env.QUARRY_AGENTS_HOME; else process.env.QUARRY_AGENTS_HOME = old; });
  process.env.QUARRY_AGENTS_HOME = home;
  await fs.mkdir(path.join(home, ".claude"));
  const s = await studio(t, {}), set = (agentGuide: boolean) => s.call("/api/settings", { agentGuide }, "PATCH"), file = (d: string) => path.join(home, d, "skills", "quarry", "SKILL.md");
  assert.equal((await set(true)).status, 200);
  const text = await fs.readFile(file(".agents"), "utf8");
  assert.equal(await fs.readFile(file(".claude"), "utf8"), text);
  assert.equal((await s.call("/agents.md")).text, text);
  const description = /^---\nname: quarry\ndescription: (.+)\n---\n/.exec(text)![1]!;
  assert.ok(description.length <= 1024, String(description.length)); // the limit of the skill format
  assert.equal(parse(/^---\n([\s\S]+?)\n---/.exec(text)![1]!).name, "quarry");
  for (const b of s.q.backends) for (const o of b.options) assert.ok(text.includes(`| \`${o.key}\` |`), `${b.id}.${o.key}`);
  await set(false);
  await assert.rejects(fs.stat(path.dirname(file(".agents"))));
  await fs.mkdir(path.dirname(file(".agents")), { recursive: true }); await fs.writeFile(file(".agents"), "mia");
  assert.equal((await set(true)).status, 409);
  await set(false);
  assert.equal(await fs.readFile(file(".agents"), "utf8"), "mia");
});

test("impostazioni di prima: OpenCode resta collegato", async (t) => {
  const home = await tempHome(t);
  await fs.writeFile(path.join(home, "config.json"), JSON.stringify({ port: 7411, modelDirs: [], backends: {}, models: [], idleMinutes: 30, syncOpencode: true }));
  const s = new Store(home); await s.load();
  assert.deepEqual([s.warning, s.config.idleMinutes, s.config.agents.opencode, s.config.agents.dsh.on], [undefined, 30, { on: true, except: [] }, false]);
  await s.update(() => {});
  assert.ok(!(await fs.readFile(s.file, "utf8")).includes("syncOpencode"));
});
