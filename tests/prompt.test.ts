import assert from "node:assert/strict";
import { test } from "node:test";
import { framed } from "../src/core/prompt.ts";

test("cornice: solo per i modelli che ne hanno bisogno e per i testi brevi", () => {
  const on = { framed: true }, s = 'neon sign that says "OPEN".';
  assert.match(framed(s, on), /^A highly detailed image of neon sign that says "OPEN"\. Everything/);
  assert.equal(framed(s, { framed: false }), s);
  assert.equal(framed(s, undefined), s);
  const long = "a red house near the lake ".repeat(10);
  assert.equal(framed(long, on), long);
  assert.equal(framed("  ", on), "  ");
});
