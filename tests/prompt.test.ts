import "./italian.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { edited, framed } from "../src/core/prompt.ts";

test("cornice: solo per i modelli che ne hanno bisogno e per i testi brevi", () => {
  const on = { framed: true }, s = 'neon sign that says "OPEN".';
  assert.match(framed(s, on), /^A highly detailed image of neon sign that says "OPEN"\. Everything/);
  assert.equal(framed(s, { framed: false }), s);
  assert.equal(framed(s, undefined), s);
  const long = "a red house near the lake ".repeat(10);
  assert.equal(framed(long, on), long);
  assert.equal(framed("  ", on), "  ");
});

test("modifica: istruzione nella forma del modello, mai due volte", () => {
  const on = { framed: true };
  assert.equal(edited(" make it night. ", on), "Edit <Picture 1>. make it night.");
  assert.equal(edited("Put <Picture 1> in a frame", on), "Put <Picture 1> in a frame");
  assert.equal(edited("make it night", { framed: false }), "make it night");
});
