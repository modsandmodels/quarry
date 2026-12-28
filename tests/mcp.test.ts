import "./italian.ts";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { TOOLS } from "../src/core/mcp.ts";
import { studio, tempHome, until } from "./helpers.ts";

type S = Awaited<ReturnType<typeof studio>>;
let n = 0;
const rpc = (s: S, method: string, params: object = {}, headers: Record<string, string> = {}) => s.call("/mcp", { jsonrpc: "2.0", id: ++n, method, params }, "POST", headers);
/** What the tool said, and whether it refused. */
const tool = async (s: S, name: string, args: object) => { const r = (await rpc(s, "tools/call", { name, arguments: args })).json.result; return { text: r.content[0].text as string, refused: r.isError === true }; };
const check = async (s: S, args: object) => JSON.parse((await tool(s, "quarry_check", { running_on: "claude", ...args })).text);

test("MCP: client nuovi e vecchi, versioni e intestazioni come da specifica", async (t) => {
  const s = await studio(t, { a: {} }), V = "io.modelcontextprotocol/protocolVersion", now = "2026-07-28", meta = { _meta: { [V]: now } }, h = (m: string, extra = {}) => ({ "mcp-protocol-version": now, "mcp-method": m, ...extra });
  const old = (await rpc(s, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "x", version: "1" } })).json.result;
  assert.deepEqual([old.protocolVersion, old.resultType, old.serverInfo.name], ["2025-06-18", undefined, "quarry"]);
  assert.match(old.instructions, /quarry_check/);
  assert.equal((await rpc(s, "initialize", { protocolVersion: "1999-01-01" })).json.result.protocolVersion, "2025-11-25");
  const note = await s.call("/mcp", { jsonrpc: "2.0", method: "notifications/initialized" });
  assert.deepEqual([note.status, note.text], [202, ""]);
  assert.deepEqual((await rpc(s, "tools/list")).json.result, { tools: TOOLS });
  const found = (await rpc(s, "server/discover", meta, h("server/discover"))).json.result;
  assert.ok(found.supportedVersions.includes(now) && found.resultType === "complete" && found.ttlMs > 0);
  assert.equal((await rpc(s, "tools/list", meta, h("tools/list"))).json.result.cacheScope, "private");
  assert.equal((await rpc(s, "tools/call", { ...meta, name: "quarry_check", arguments: { running_on: "x" } }, h("tools/call", { "mcp-name": "quarry_check" }))).json.result.resultType, "complete");
  for (const [m, p, head, status, code] of [
    ["tools/list", meta, h("tools/call"), 400, -32020], ["tools/list", meta, {}, 400, -32020], ["tools/call", { ...meta, name: "quarry_check" }, h("tools/call", { "mcp-name": "altro" }), 400, -32020],
    ["tools/list", { _meta: { [V]: "2030-01-01" } }, {}, 400, -32022], ["nessuno", meta, h("nessuno"), 404, -32601], ["tools/call", { name: "nessuno" }, {}, 200, -32602],
  ] as const) { const r = await rpc(s, m, p, head); assert.deepEqual([r.status, r.json.error.code], [status, code], m); }
  assert.deepEqual([(await s.call("/mcp", "{", "POST")).json.error.code, (await s.call("/mcp", [], "POST")).json.error.code, (await s.call("/mcp")).status], [-32700, -32600, 405]);
  assert.equal((await rpc(s, "tools/list", {}, { origin: "http://example.com" })).status, 403);
  await s.call("/api/settings", { mcp: false }, "PATCH");
  assert.equal((await rpc(s, "tools/list")).status, 404);
});

test("MCP: senza un controllo appena fatto non passa niente", async (t) => {
  const s = await studio(t, { a: { text: "quattro" }, b: {} }), ask = (args: object) => tool(s, "quarry_ask", { prompt: "2+2?", model: "a", ...args });
  for (const pass of [undefined, "inventato"]) assert.match((await ask({ pass })).text, /No valid pass/);
  assert.equal((await check(s, {})).pass, undefined); // looking around gives none
  assert.equal(s.q.engine.state.status, "idle");
  const { pass, allowed } = await check(s, { model: "a" });
  assert.equal(allowed, true);
  assert.deepEqual(await ask({ pass }), { text: "quattro", refused: false });
  assert.ok((await ask({ pass })).refused); // good once
  assert.match((await ask({ pass: (await check(s, { model: "b" })).pass })).text, /for b/);
  const stale = (await check(s, { model: "a" })).pass;
  await s.call("/api/unload", {});
  assert.match((await ask({ pass: stale })).text, /has changed/);
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const late = (await check(s, { model: "a" })).pass;
  t.mock.timers.tick(121_000);
  assert.match((await ask({ pass: late })).text, /older than two minutes/);
  t.mock.timers.reset();
  assert.match((await tool(s, "quarry_speak", { pass: (await check(s, { model: "a" })).pass, model: "a", text: "x" })).text, /text model/);
  assert.equal((await check(s, { model: "x" })).allowed, false);
  assert.ok((await tool(s, "quarry_check", {})).refused); // it must say who it is
});

test("MCP: chi gira su Quarry non si scarica da solo per sbaglio, nemmeno se mente", async (t) => {
  const s = await studio(t, { a: { tool: "quarry_check" }, b: { text: "sono b" } }), go = async (running_on: string, extra: object = {}) => { const c = await check(s, { running_on, model: "b" }); return { c, r: await tool(s, "quarry_ask", { pass: c.pass, model: "b", prompt: "x", ...extra }) }; };
  await s.call("/api/load", { model: "a" });
  for (const name of ["a", "quarry/A"]) { const { c, r } = await go(name); assert.match(c.you, /You are a/); assert.match(c.effect, /unloads you/); assert.ok(r.refused && /unload_me/.test(r.text)); }
  assert.equal(s.q.engine.state.model, "a");
  // Its own reply gave it away, whatever it says of itself: asked in the check, or only in the call.
  for (const stream of [true, false]) {
    await s.chat("a", { stream });
    const { c, r } = await go("claude");
    assert.match(c.you, /saw it/); assert.ok(r.refused);
  }
  const c = await check(s, { running_on: "claude", model: "b" });
  await s.chat("a");
  assert.ok((await tool(s, "quarry_ask", { pass: c.pass, model: "b", prompt: "x" })).refused);
  assert.equal(s.q.engine.state.model, "a");
  // Somebody else may, and so may the model itself once it accepts.
  assert.equal((await go("a", { unload_me: true })).r.text, "sono b");
  await s.call("/api/load", { model: "a" });
  assert.match((await go("claude")).c.effect, /unloads a/);
  assert.equal(s.q.engine.state.model, "b");
});

test("MCP: chi sta rispondendo non viene interrotto, e la memoria conta", async (t) => {
  const s = await studio(t, { a: { replyMs: 600 }, b: {} }), pass = (await check(s, { model: "b" })).pass;
  const busy = s.chat("a");
  await until(() => s.q.engine.state.inFlight === 1);
  const c = await check(s, { model: "b" });
  assert.deepEqual([c.allowed, c.pass], [false, undefined]); assert.match(c.why, /answering/);
  assert.ok((await tool(s, "quarry_ask", { pass, model: "b", prompt: "x" })).refused);
  assert.equal((await busy).status, 200);
  const free = (await check(s, { model: "b" })).pass; // enough memory at the check, no longer at the call
  s.q.models.find((m) => m.id === "b")!.sizeBytes = 2 ** 60;
  assert.match((await tool(s, "quarry_ask", { pass: free, model: "b", prompt: "x" })).text, /Not enough memory/);
  assert.equal(s.q.engine.state.model, "a");
});

test("MCP: una chiamata lunga dà segni di vita, chi se ne va la ferma", async (t) => {
  const s = await studio(t, { a: { replyMs: 400, text: "ecco" } }, { waitNoticeMs: 50 }), pass = (await check(s, { model: "a" })).pass;
  const r = await rpc(s, "tools/call", { name: "quarry_ask", arguments: { pass, model: "a", prompt: "x" }, _meta: { progressToken: 7 } }, { accept: "application/json, text/event-stream" });
  const events = r.text.split("\n").filter((l) => l.startsWith("data: ")).map((l) => JSON.parse(l.slice(6)));
  assert.equal(events[0].params.progressToken, 7);
  assert.equal(events.at(-1).result.content[0].text, "ecco");
  const gone = new AbortController(), next = (await check(s, { model: "a" })).pass;
  const left = fetch(`${s.base}/mcp`, { method: "POST", signal: gone.signal, headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "quarry_ask", arguments: { pass: next, model: "a", prompt: "x" } } }) }).catch(() => null);
  await until(() => s.q.engine.state.inFlight === 1);
  gone.abort(); await left;
  await until(() => s.q.engine.state.inFlight === 0, 300);
});

test("MCP in OpenCode: accanto a quelli degli altri, e se ne va con l'interruttore", async (t) => {
  const home = await tempHome(t), old = process.env.QUARRY_OPENCODE_DIR, file = path.join(home, "opencode.json"), mine = { type: "local", command: ["x"] };
  t.after(() => { if (old === undefined) delete process.env.QUARRY_OPENCODE_DIR; else process.env.QUARRY_OPENCODE_DIR = old; });
  process.env.QUARRY_OPENCODE_DIR = home;
  await fs.writeFile(file, JSON.stringify({ mcp: { servers: { altro: mine } } }));
  const s = await studio(t, { a: {} }), read = async () => JSON.parse(await fs.readFile(file, "utf8")).mcp.servers;
  await s.call("/api/settings", { agents: { opencode: { on: true } } }, "PATCH");
  assert.deepEqual(Object.keys(await read()), ["altro", "quarry"]);
  assert.match((await read()).quarry.url, /^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
  await s.call("/api/settings", { mcp: false }, "PATCH");
  assert.deepEqual(await read(), { altro: mine });
  await s.call("/api/settings", { mcp: true }, "PATCH");
  await s.call("/api/settings", { agents: { opencode: { on: false } } }, "PATCH");
  assert.deepEqual(await read(), { altro: mine });
});

test("MCP: un controllo durante una risposta che nomina gli strumenti non la interrompe", async (t) => {
  const s = await studio(t, { a: {} }), follow = s.q.mcp.watch("a");
  follow(Buffer.from("quarry_check"));
  await check(s, {});
  follow(Buffer.from("altro"));
});
