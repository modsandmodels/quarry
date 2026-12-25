import assert from "node:assert/strict";
import { test } from "node:test";
import { framed, isItalian } from "../src/core/prompt.ts";

test("italiano riconosciuto anche in poche parole, il resto lasciato com'è", () => {
  for (const s of ["cane marrone in stazione centrale a Milano", "gatto nero sul tetto di notte", "barca a vela al tramonto", "tazza rossa", "cane marrone", "Gatto nero", "gatto", "drago rosso, stile acquerello", "logo minimalista di una volpe arancione su sfondo bianco",
    'insegna al neon con scritto "WE ARE OPEN"', "motorino parcheggiato in un vicolo di Napoli", "primo piano di una rana verde", "robot che annaffia le piante", "fai una foto di un falegname al lavoro", "una ragazza con t-shirt dei Metallica al concerto rock", "città futuristica cyberpunk di notte"]) assert.ok(isItalian(s), s);
  for (const s of ["a brown dog at the station", "red panda", "a pizza", "orange sunrise", "sailing boat at sunset", "black cat on the roof at night", "portrait of a samurai in a bamboo forest", "a woman eating spaghetti in Roma", 'a neon sign that says "APERTO DI NOTTE"', "minimalist fox logo, white background",
    "ein brauner Hund am Bahnhof", "一只猫", "", "123"]) assert.ok(!isItalian(s), s);
});

test("cornice: solo per i modelli che ne hanno bisogno, solo per l'italiano breve, senza virgolette aggiunte", () => {
  const on = { framed: true }, s = 'insegna con scritto "APERTO".';
  assert.match(framed(s, on), /^Immagine dettagliata di insegna con scritto "APERTO"\. Il soggetto/);
  assert.equal(framed(s, { framed: false }), s);
  assert.equal(framed(s, undefined), s);
  assert.equal(framed("a brown dog at the station", on), "a brown dog at the station");
  const long = "una casa rossa vicino al lago ".repeat(10);
  assert.equal(framed(long, on), long);
});
