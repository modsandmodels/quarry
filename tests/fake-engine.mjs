// A small stand-in for an engine. The model file says how it should behave.
import http from "node:http";
import { readFileSync } from "node:fs";
import { spawn } from "node:child_process";
const [, , model, port, id] = process.argv;
const how = JSON.parse(readFileSync(model, "utf8"));
if (how.crashOnLoad) { console.error("error: out of memory"); process.exit(1); }
if (how.ignoreTerm) process.on("SIGTERM", () => {});
if (how.child) console.log(`child ${spawn(process.execPath, ["-e", "setInterval(()=>{},1e3)"], { stdio: "ignore" }).pid}`);
const readyAt = Date.now() + (how.loadMs ?? 0);
const requests = [];
http.createServer(async (req, res) => {
  const json = (o, s = 200) => { res.writeHead(s, { "content-type": "application/json" }); res.end(JSON.stringify(o)); };
  if (req.url === "/health") return json({ loaded: Date.now() >= readyAt, loading: Date.now() < readyAt, percent: 40 });
  if (req.url === "/metrics") return json({ live: { state: "idle" }, requests });
  let raw = ""; for await (const d of req) raw += d;
  const body = JSON.parse(raw);
  if (how.crashOnReply) { if (body.stream) { res.writeHead(200, { "content-type": "text/event-stream" }); res.write("data: {}\n\n"); } setTimeout(() => process.exit(3), 50); return; }
  if (how.refuse) return json({ error: { message: "contesto superato" } }, 400);
  requests.unshift({ time: Date.now() / 1000, prompt_tokens: 110, reused: 10, output_tokens: 5, prompt_ms: 500, decode_tok_s: 42, hit_rate: 0.6, drafts_offered: 10, drafts_accepted: 5 });
  await new Promise((r) => setTimeout(r, how.replyMs ?? 0));
  const timings = { prompt_n: 100, cache_n: 10, prompt_per_second: 200, predicted_n: 5, predicted_per_second: 42 };
  if (body.stream) {
    res.writeHead(200, { "content-type": "text/event-stream" });
    if (how.tool) res.write(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ function: { name: `quarry_${how.tool}` } }] } }] })}\n\n`);
    for (let i = 0; i < (how.chunks ?? 1); i++) { res.write(`data: {"from":"${id}","i":${i}}\n\n`); await new Promise((r) => setTimeout(r, how.chunkMs ?? 0)); }
    res.end(`data: ${JSON.stringify({ timings })}\n\ndata: [DONE]\n\n`);
  } else json({ from: id, timings, choices: [{ message: how.tool ? { tool_calls: [{ function: { name: how.tool } }] } : { content: how.text ?? "" }, finish_reason: "stop" }] });
}).listen(Number(port), "127.0.0.1");
