// A small stand-in for sd-server's job API. The "model" file says how it should behave.
import http from "node:http";
import { readFileSync } from "node:fs";
const arg = (n) => process.argv[process.argv.indexOf(n) + 1], how = JSON.parse(readFileSync(arg("--diffusion-model"), "utf8")), jobs = new Map();
const png = (w, h) => { const b = Buffer.alloc(58); Buffer.from("89504e470d0a1a0a", "hex").copy(b); b.writeUInt32BE(w, 16); b.writeUInt32BE(h, 20); return b.toString("base64"); };
const at = (j) => {
  const t = Date.now() - j.t, step = how.stepMs ?? 30;
  j.done = Math.min(Math.floor(t / step), (j.done ?? -1) + 1); // one step at each look, so that a busy computer sees them all
  const { done } = j;
  if (j.cancel) return { status: "cancelled", error: { message: "job cancelled by client" } };
  if (how.fail && done > 1) return { status: "failed", error: { message: "memoria finita" } };
  if (done < 1) return { status: "generating", progress: { stage: "preparing", completed: null, total: null } };
  if (done <= j.steps) return { status: "generating", progress: { stage: "sampling", completed: done, total: j.steps } };
  if (done <= j.steps + 2) return { status: "generating", progress: { stage: "tiling", completed: done - j.steps, total: 2 } };
  return { status: "completed", result: { images: [{ b64_json: how.garbage ? "bm8=" : png(j.w, j.h) }] } };
};
http.createServer(async (req, res) => {
  const json = (o, s = 200) => { res.writeHead(s, { "content-type": "application/json" }); res.end(JSON.stringify(o)); };
  if (req.url === "/v1/models") return json({ data: [] });
  let raw = ""; for await (const d of req) raw += d;
  if (req.url === "/sdcpp/v1/img_gen") {
    if (how.old) return json({ error: "not found" }, 404);
    if (how.die) setTimeout(() => process.exit(3), 60);
    const b = JSON.parse(raw), id = `job_${jobs.size}`;
    console.log(`request ${JSON.stringify({ ...b, ref_images: b.ref_images?.map((r) => r.slice(0, 200)) })}`); // the log cuts long lines
    jobs.set(id, { t: Date.now(), steps: b.sample_params.sample_steps, w: b.width, h: b.height });
    return json({ id }, 202);
  }
  const m = /^\/sdcpp\/v1\/jobs\/(\w+)(\/cancel)?$/.exec(req.url), j = m && jobs.get(m[1]);
  if (!j) return json({ error: "job not found" }, 404);
  if (m[2]) j.cancel = true;
  json(at(j));
}).listen(Number(arg("--listen-port")), "127.0.0.1");
