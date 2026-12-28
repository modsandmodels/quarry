import "./italian.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { pidOf, sessionsOf } from "../src/core/peer.ts";
import { freeMiB, readGpus, windowsCards } from "../src/core/system.ts";

test("schede su Windows: memoria dal registro, uso solo quando si sa di quale scheda è", () => {
  const gib = 2 ** 30, one = `card|${16 * gib}|AMD Radeon RX 9070\r\nuse|${3 * gib}\r\nuse|0\r\n`;
  assert.deepEqual(windowsCards(one), [{ name: "AMD Radeon RX 9070", totalMiB: 16384, usedMiB: 3072, utilization: null, temperature: null }]);
  const two = windowsCards(`${one}use|${gib}\r\n`);
  assert.deepEqual([two[0]!.usedMiB, freeMiB(two[0]!)], [null, 16384]);
  assert.deepEqual(windowsCards(`card|${16 * gib}|NVIDIA GeForce RTX 5070 Ti\ncard|${gib / 2}|AMD Radeon(TM) Graphics\nuse|1`), []);
  assert.deepEqual(windowsCards("errore"), []);
});

test("Windows condiviso: di chi è una connessione", () => {
  const table = "\r\nConnessioni attive\r\n\r\n  Proto  Indirizzo locale  Indirizzo esterno  Stato  PID\r\n  TCP    127.0.0.1:7411    0.0.0.0:0    LISTENING    40\r\n  TCP    127.0.0.1:7411    127.0.0.1:50111    ESTABLISHED    40\r\n  TCP    127.0.0.1:50111    127.0.0.1:7411    ESTABLISHED    912\r\n";
  assert.deepEqual([pidOf(table, 50111, 7411), pidOf(table, 50112, 7411), pidOf("", 1, 2)], [912, null, null]);
  assert.deepEqual(sessionsOf('"explorer.exe","1204","Console","1","98.304 K"\r\n"explorer.exe","7000","RDP-Tcp#3","2","88,000 K"\r\n'), [1, 2]);
  assert.deepEqual(sessionsOf("INFO: No tasks are running which match the specified criteria."), []);
});

test("schede di questo computer: solo cifre plausibili", async () => {
  for (const g of await readGpus()) assert.ok(g.name && g.totalMiB > 0 && (g.usedMiB === null || (g.usedMiB >= 0 && g.usedMiB <= g.totalMiB)), JSON.stringify(g));
});
