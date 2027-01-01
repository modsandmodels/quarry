/**
 * The real thing, on a clean computer: install the engines as a user would, download a model, make a picture and a recording.
 * For the build machines, which have no graphics card: `node scripts/try-for-real.ts text|images|voice|basalt`. It downloads gigabytes.
 */
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Quarry } from "../src/core/quarry.ts";
import { createServer, listen } from "../src/core/server.ts";
import { sleep } from "../src/core/util.ts";

const what = process.argv[2] ?? "", home = await fs.mkdtemp(path.join(os.tmpdir(), "quarry-real-")), dir = path.join(home, "models");
await fs.mkdir(dir);
await fs.writeFile(path.join(home, "config.json"), JSON.stringify({ agentGuide: false, updates: false, language: "en", modelDirs: [dir] }));
process.env.QUARRY_HOME = home; // the engines go there too
const q = new Quarry(home), since = Date.now();
q.voices.shipped = path.join(import.meta.dirname, "..", "assets", "voices");
q.gallery.dir = path.join(home, "pictures"); q.sounds.dir = path.join(home, "sounds");
await q.start();
const server = createServer(q), base = `http://127.0.0.1:${await listen(server, 0)}`;
const say = (s: string) => console.log(`[${Math.round((Date.now() - since) / 1000)} s] ${s}`);
const call = async (p: string, body?: object): Promise<any> => { const r = await fetch(base + p, body && { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }), j = await r.json(); if (!r.ok) throw new Error(`${p}: ${JSON.stringify(j)}`); return j; };
const need = (ok: unknown, why: string) => { if (!ok) throw new Error(why); };

async function install(id: string): Promise<void> {
  await call(`/api/engines/${id}`, {});
  await q.engines.settled();
  need(!q.engines.last?.error, `${id}: ${q.engines.last?.error}`);
  need(q.detections[id]?.installed, `${id}: ${JSON.stringify(q.detections[id])}`);
  say(`${id} ${q.engines.installed(id)!.tag} (${q.engines.installed(id)!.variant || "only one"}): ${q.detections[id]!.path}`);
}
async function download(body: object, route: string): Promise<void> {
  await call(route, body);
  for (let n = 0; ; n++) {
    const d = q.downloads.list().at(-1)!;
    if (d.status === "done") break;
    need(d.status !== "error", d.error ?? "");
    if (n % 30 === 0) say(`${d.name}: ${Math.round((d.doneBytes / d.totalBytes) * 100)}%`);
    await sleep(1000);
  }
  say(`models: ${q.models.map((m) => `${m.name} (${m.kind})${m.problem ? `: ${m.problem}` : ""}`).join(", ")}`);
}

try {
  if (what === "text") {
    await install("llama.cpp");
    const repo = await q.hub.repo("unsloth/Qwen3-0.6B-GGUF"), c = repo.choices.find((x) => /Q4_K_M/.test(x.name))!;
    await download({ repo: repo.id, rev: repo.rev, name: c.name }, "/api/hub/downloads");
    const r = await call("/v1/chat/completions", { model: q.models[0]!.id, messages: [{ role: "user", content: "Say hello." }], max_tokens: 30 });
    need(r.choices[0].message, JSON.stringify(r)); say(`answer: ${JSON.stringify(r.choices[0].message).slice(0, 200)}`);
  } else if (what === "images") {
    await install("stable-diffusion.cpp");
    await download({ id: "z-image-turbo" }, "/api/hub/sets");
    await call("/api/draw", { model: q.models[0]!.id, prompt: "A red apple on a wooden table", size: "256x256", steps: 4 });
    for (let n = 0; q.studio.current; n++) { if (n % 30 === 0) say(`drawing: ${q.studio.current.phase} ${q.studio.current.step ?? ""}`); await sleep(1000); }
    need(!q.studio.last?.error, String(q.studio.last?.error));
    const [p] = await q.gallery.list(), png = await fs.readFile(path.join(q.gallery.dir, p!.name));
    need(png.length > 20_000, `the picture is only ${png.length} bytes`); say(`picture: ${p!.name}, ${png.length} bytes`);
    await fs.mkdir("made", { recursive: true }); await fs.writeFile(`made/${process.platform}.png`, png);
  } else if (what === "voice") {
    await install("audio.cpp");
    await download({ id: "ming-3-tts" }, "/api/hub/sets");
    const m = q.models.find((x) => x.kind === "speech")!;
    await call("/api/speak", { model: m.id, text: "Good morning. The kettle is on, and the train leaves at nine.", voice: m.speech!.builtin[0]!.id, language: "en" });
    for (let n = 0; q.speaker.current; n++) { if (n % 30 === 0) say("speaking"); await sleep(1000); }
    need(!q.speaker.last?.error, String(q.speaker.last?.error));
    const [s] = await q.sounds.list(), wav = await fs.readFile(path.join(q.sounds.dir, s!.name));
    need(wav.length > 100_000, `the recording is only ${wav.length} bytes`); say(`recording: ${s!.name}, ${wav.length} bytes, ${JSON.stringify(s!.info).slice(0, 400)}`);
    await fs.mkdir("made", { recursive: true }); await fs.writeFile(`made/${process.platform}.wav`, wav);
  } else if (what === "basalt") {
    // No model: it needs a card. Everything around it, its server included, is there and starts.
    await install("basalt");
    const program = q.detections.basalt!.path!, { spawnSync } = await import("node:child_process"), libraries = await q.engines.libraries();
    const place = process.platform === "win32" ? "PATH" : "LD_LIBRARY_PATH", r = spawnSync(program, ["doctor"], { encoding: "utf8", env: { ...process.env, [place]: [libraries, process.env[place]].filter(Boolean).join(path.delimiter) } });
    console.log(r.stdout, r.stderr);
    need(libraries, "cuBLAS was not downloaded"); need(!/uv sync/.test(r.stdout + r.stderr), "its Python environment is not complete");
  } else throw new Error("text, images, voice or basalt");
  say("done");
} catch (e) { console.error(e); console.error(q.engine.logs.slice(-60).join("\n")); process.exitCode = 1; }
finally { server.closeAllConnections(); server.close(); await q.close(); await fs.rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => {}); }
process.exit();
