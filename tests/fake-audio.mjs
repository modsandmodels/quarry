// A small stand-in for audiocpp_server. The "voice" says how it should behave in a file beside the model.
import http from "node:http";
import { existsSync, readFileSync } from "node:fs";
if (process.argv.includes("--version")) { console.log("audio.cpp 9.9.9\nbackends: cpu"); process.exit(0); }
const conf = JSON.parse(readFileSync(process.argv[process.argv.indexOf("--config") + 1], "utf8")), model = conf.models[0], file = `${model.path}.how`, how = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
console.log(`models ${conf.models.map((m) => m.id).join(",")} cache ${model.session_options?.["ming3_tts.reference_cache"]}`);
const wav = (seed, s) => { const n = Math.round(44100 * s), b = Buffer.alloc(44 + 2 * n); b.write("RIFF"); b.writeUInt32LE(36 + 2 * n, 4); b.write("WAVEfmt ", 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(44100, 24); b.writeUInt32LE(88200, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write("data", 36); b.writeUInt32LE(2 * n, 40);
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(8000 * Math.sin((2 * Math.PI * (200 + (seed % 100)) * i) / 44100)), 44 + 2 * i); return b; };
http.createServer(async (req, res) => {
  const json = (o, s = 200) => { res.writeHead(s, { "content-type": "application/json" }); res.end(JSON.stringify(o)); };
  if (req.url === "/health") return json({ status: "ok" });
  const parts = []; for await (const d of req) parts.push(d);
  const raw = Buffer.concat(parts);
  if (req.url === "/v1/audio/alignments") {
    if (how.noWords) return json({ error: { message: "lingua sconosciuta" } }, 400);
    const get = (k) => new RegExp(`name="${k}"\r\n\r\n([^\r]*)`).exec(raw.toString("latin1"))?.[1];
    if (!raw.includes("RIFF") || get("model") !== "words" || get("language") !== "English") return json({ error: { message: "richiesta sbagliata" } }, 400);
    return json({ words: get("text").split(" ").map((word, i) => ({ word, start: i / 3, end: (i + 1) / 3, confidence: 0 })) });
  }
  const b = JSON.parse(raw); if (b.voice_ref) b.ref_s = (readFileSync(b.voice_ref).length - 44) / 88200; console.log(`request ${JSON.stringify(b)}`);
  if (how.die) return process.exit(3);
  if (how.fail) return json({ error: { message: "testo non valido" } }, 400);
  await new Promise((r) => setTimeout(r, how.ms ?? 0));
  const out = how.garbage ? Buffer.from("no") : wav(b.seed, 1); res.writeHead(200, { "content-type": "audio/wav" }); res.end(out);
}).listen(conf.port, "127.0.0.1");
