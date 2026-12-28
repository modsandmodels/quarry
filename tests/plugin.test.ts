import "./italian.ts";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { pill, rows, type Status } from "../integrations/opencode/gui/format.ts";

const gui = path.join(import.meta.dirname, "../integrations/opencode/gui");
const base: Status = {
  status: "ready", progress: null, error: null, warning: null, inFlight: 0, model: { id: "m", name: "M", moe: true },
  backend: { id: "b", name: "B", metrics: ["promptTps", "decodeTps", "expertHit"] },
  metrics: { promptTps: 316, decodeTps: 121.4, expertHit: 0.645 }, system: { ram: { usedMiB: 1, totalMiB: 2 }, gpus: [], engine: null },
};
const t = (k: string) => k;

test("plugin: mostra le misure e dice perché manca un valore", () => {
  assert.equal(pill(base, t), "121 tok/s · 64.5%");
  const hit = (s: Partial<Status>) => rows({ ...base, metrics: {}, ...s }, t)[2]!.value;
  assert.equal(hit({}), "waiting");
  assert.equal(hit({ model: { id: "m", name: "M", moe: false } }), "notMoe");
  assert.equal(hit({ backend: { id: "l", name: "L", metrics: ["decodeTps"] } }), "unavailable");
  assert.equal(pill({ ...base, metrics: {} }, t), "ready");
  assert.equal(pill({ ...base, status: "loading", progress: 0.4 }, t), "loading 40%");
  assert.equal(rows({ ...base, metrics: { expertHit: 0 } }, t)[2]!.value, "0.0%");
});

test("plugin: le due lingue hanno le stesse voci", async () => {
  const keys = async (l: string) => Object.keys(JSON.parse(await fs.readFile(path.join(gui, "locales", `${l}.json`), "utf8"))).sort();
  assert.deepEqual(await keys("it"), await keys("en"));
});
