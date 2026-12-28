import "./italian.ts";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { inspect } from "../src/core/modelfile.ts";
import { editSize, COMMON, FAMILIES, grouped, listed, ratio, sides, sizeProblem, sizesOf } from "../src/core/sizes.ts";
import { Store } from "../src/core/store.ts";
import { studio, tempHome } from "./helpers.ts";

/** A .safetensors with these weights and nothing inside them. Shapes are written outermost first, as that format does. */
const weights = (names: Record<string, number[]>, meta?: object) => {
  const head = Buffer.from(JSON.stringify({ ...(meta ? { __metadata__: meta } : {}), ...Object.fromEntries(Object.entries(names).map(([k, shape]) => [k, { dtype: "F32", shape, data_offsets: [0, 0] }])) })), n = Buffer.alloc(8);
  n.writeBigUInt64LE(BigInt(head.length));
  return Buffer.concat([n, head]);
};
const H3 = { "model.diffusion_model.video_patch_proj.weight": [5376, 96], "model.diffusion_model.condition_proj.weight": [1, 1] };
const FLUX = { "double_blocks.0.img_attn.qkv.weight": [1, 1], "img_in.weight": [3072, 64], "txt_in.weight": [3072, 4096] };
const XL = { "model.diffusion_model.label_emb.0.0.weight": [1, 1], "model.diffusion_model.middle_block.1.norm.weight": [1], "model.diffusion_model.input_blocks.0.0.weight": [320, 4, 3, 3] };

test("formati: il motore li prende così come sono, ognuno col suo gruppo e senza ripetizioni", () => {
  for (const [id, f] of [...Object.entries(FAMILIES), ["comuni", { step: 32, sizes: COMMON }] as const]) {
    assert.ok(f.sizes.length && new Set(f.sizes).size === f.sizes.length, id);
    for (const s of f.sizes) { assert.equal(sizeProblem(s, f.step), null, `${id} ${s}`); assert.notEqual(ratio(s), "", s); }
    assert.deepEqual(grouped([...f.sizes]).flatMap(([, l]) => l).sort(), [...f.sizes].sort());
  }
  assert.equal(COMMON.length, 13);
  assert.deepEqual(["1152x896", "896x1152", "1280x1024", "1600x640"].map(ratio), ["4:3", "3:4", "5:4", ""]);
  assert.ok(FAMILIES["ideogram-4"]!.sizes.every((s) => Math.max(...sides(s)) <= 2048));
  assert.match(sizeProblem("1000x1000", 32)!, /992 × 992|1024 × 1024/);
  for (const bad of ["10x10", "4128x1024", "1024", "1e3x1024", "0064x0064", 5, null, "1024x1024x1"]) assert.ok(sizeProblem(bad), String(bad));
});

test("riconoscimento: solo quando i pesi lo dicono, altrimenti nessuna invenzione", async (t) => {
  const d = await tempHome(t), of = async (name: string, b: Buffer | string) => { const f = path.join(d, name); await fs.writeFile(f, b); return inspect(f); };
  assert.equal((await of("a.safetensors", weights(H3))).family, "minimax-h3-image");
  assert.equal((await of("video.safetensors", weights({ ...H3, "model.diffusion_model.audio_patch_proj.weight": [1, 1] }))).family, undefined);
  assert.equal((await of("f.safetensors", weights(FLUX))).family, "flux-1");
  assert.equal((await of("fill.safetensors", weights({ ...FLUX, "img_in.weight": [3072, 384] }))).family, undefined);
  assert.equal((await of("chroma.safetensors", weights({ ...FLUX, "distilled_guidance_layer.in_proj.weight": [1, 1] }))).family, undefined);
  assert.equal((await of("xl.safetensors", weights(XL))).family, "sdxl");
  const turbo = await of("sd_xl_turbo.safetensors", weights(XL, { "modelspec.resolution": "512x512" }));
  assert.deepEqual([turbo.family, turbo.resolution], [undefined, "512x512"]);
  assert.deepEqual(sizesOf(turbo).native, ["512x512"]);
  const said = sizesOf(await of("x.safetensors", weights({}, { "modelspec.resolution": "1024x1024" })));
  assert.deepEqual([said.known, said.source, said.native.length], [null, "file", 5]);
  for (const junk of [weights({}, { "modelspec.resolution": "grande" }), weights(H3).subarray(0, 40), "{}", "", Buffer.alloc(20, 255)]) {
    const i = await of("rotto.safetensors", junk), s = sizesOf(i);
    assert.deepEqual([i.problem, s.known, s.source, s.shown.length], [undefined, null, null, 13]);
  }
});

test("scelta per modello: aggiunti, nascosti, eliminati, ricordati al riavvio", async (t) => {
  const s = await studio(t, { testo: {} }), file = path.join(s.dir, "h3.safetensors"), other = path.join(s.dir, "boh.safetensors");
  await fs.writeFile(file, weights(H3)); await fs.writeFile(other, weights({}));
  const { id } = (await s.call("/api/models", { path: file })).json, { id: id2 } = (await s.call("/api/models", { path: other })).json;
  const sizes = async (m = id) => (await s.call("/api/state")).json.models.find((x: any) => x.id === m).sizes, set = (v: unknown, m = id) => s.call(`/api/models/${m}`, { sizes: v }, "PATCH");
  const first = await sizes();
  assert.deepEqual([first.cfg, first.framed, (await sizes(id2)).cfg, (await sizes(id2)).framed], [1, true, null, false]);
  assert.deepEqual([first.known, first.step, first.shown.includes("4096x4096"), first.shown.includes("1024x1024")], ["MiniMax-H3-Image", 32, true, false]);
  assert.ok(listed(first).includes("1024x1024")); // offered in the window, not ticked
  assert.equal((await set({ added: ["1024x1024", "1600x640", "2048x2048"], hidden: ["4096x4096", "64x64"] })).status, 200);
  const now = await sizes();
  assert.deepEqual([now.added, now.hidden], [["1024x1024", "1600x640"], ["4096x4096"]]); // only what differs
  assert.ok(now.shown.includes("1600x640") && !now.shown.includes("4096x4096"));
  assert.equal((await sizes(id2)).shown.length, 13); // the other model is untouched
  const again = new Store(s.home); await again.load();
  assert.equal(again.warning, undefined);
  assert.deepEqual(again.config.models.find((m) => m.id === id)!.sizes, { added: now.added, hidden: now.hidden });
  await s.call(`/api/models/${id}`, { options: { steps: 6 } }, "PATCH");
  assert.deepEqual((await sizes()).added, now.added); // another change leaves them alone
  for (const bad of [{ added: ["1040x1024"], hidden: [] }, { added: ["9000x64"], hidden: [] }, { added: [3], hidden: [] }, { added: "x", hidden: [] }, {}, { added: [], hidden: first.native }]) assert.equal((await set(bad)).status, 400, JSON.stringify(bad));
  assert.deepEqual(await sizes(), now);
  assert.equal((await set({ added: [], hidden: [] }, "testo")).status, 400);
  assert.equal((await s.call("/api/draw", { model: id, prompt: "x", size: "1040x1024" })).status, 400);
  assert.equal((await set(null)).status, 200);
  assert.deepEqual(await sizes(), first);
  assert.equal("sizes" in s.q.store.config.models.find((m) => m.id === id)!, false);
});

test("ultimo formato: uno per modello, ricordato al riavvio, mai uno impossibile", async (t) => {
  const s = await studio(t, { testo: {} }), file = path.join(s.dir, "h3.safetensors"), other = path.join(s.dir, "boh.safetensors");
  await fs.writeFile(file, weights(H3)); await fs.writeFile(other, weights({}));
  const { id } = (await s.call("/api/models", { path: file })).json, { id: id2 } = (await s.call("/api/models", { path: other })).json;
  const last = async () => { const all = (await s.call("/api/state")).json.models; return [id, id2].map((i) => all.find((x: any) => x.id === i).sizes.last); }, set = async (m: string, b: object) => (await s.call(`/api/models/${m}`, b, "PATCH")).status;
  assert.deepEqual(await last(), [null, null]);
  assert.deepEqual([await set(id, { size: "2048x2048" }), await set(id2, { size: "1360x768" })], [200, 200]);
  assert.deepEqual(await last(), ["2048x2048", "1360x768"]);
  for (const size of ["1040x1024", "9000x64", "", 5, null]) assert.equal(await set(id, { size }), 400, String(size));
  assert.equal(await set("testo", { size: "1024x1024" }), 400);
  await set(id, { sizes: { added: [], hidden: ["2048x2048"] } }); await set(id, { sizes: null }); await set(id, { options: { steps: 6 } });
  assert.deepEqual(await last(), ["2048x2048", "1360x768"]);
  const again = new Store(s.home); await again.load();
  assert.deepEqual([id, id2].map((i) => again.config.models.find((m) => m.id === i)!.size), ["2048x2048", "1360x768"]);
  assert.equal(sizesOf({}, undefined, "rotto").last, null);
});

test("formato di una modifica: quello dell'immagine, sempre possibile per il modello", () => {
  assert.equal(editSize(2048, 1152, 32), "2048x1152");
  assert.equal(editSize(1920, 1080, 32), "1920x1088");
  assert.equal(editSize(1024, 1024, 32, 4), "2048x2048");
  assert.equal(editSize(1920, 1080, 32, 4), "2720x1536");
  assert.equal(editSize(8000, 6000, 32), "4096x3072");
  for (const [w, h] of [[300, 200], [50, 4000], [1, 1], [12000, 100], [4095, 4095], [1023, 1777]] as const) for (const step of [16, 32, 64]) assert.equal(sizeProblem(editSize(w, h, step), step), null, `${w}x${h}/${step}`);
});
