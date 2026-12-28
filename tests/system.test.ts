import "./italian.ts";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { test } from "node:test";
import { studio } from "./helpers.ts";
import { pidOf, sessionOf, uidOf } from "../src/core/peer.ts";
import { freeMiB, readGpus, windowsCards } from "../src/core/system.ts";

test("schede su Windows: memoria dal registro, uso solo quando si sa di quale scheda è", () => {
  const gib = 2 ** 30, one = `card|${16 * gib}|AMD Radeon RX 9070\r\nuse|${3 * gib}\r\nuse|0\r\n`;
  assert.deepEqual(windowsCards(one), [{ name: "AMD Radeon RX 9070", totalMiB: 16384, usedMiB: 3072, utilization: null, temperature: null }]);
  assert.equal(windowsCards(`${one}card|${8 * gib}|NVIDIA GeForce RTX 4060`)[0]!.usedMiB, null); // the figure may be the other card's
  const two = windowsCards(`${one}use|${gib}\r\n`);
  assert.deepEqual([two[0]!.usedMiB, freeMiB(two[0]!)], [null, 16384]);
  assert.deepEqual(windowsCards(`card|${16 * gib}|NVIDIA GeForce RTX 4070\ncard|${gib / 2}|AMD Radeon(TM) Graphics\nuse|1`), []);
  assert.deepEqual(windowsCards("errore"), []);
});

test("Windows condiviso: di chi è una connessione", () => {
  const table = "\r\nConnessioni attive\r\n\r\n  Proto  Indirizzo locale  Indirizzo esterno  Stato  PID\r\n  TCP    127.0.0.1:7411    0.0.0.0:0    LISTENING    40\r\n  TCP    127.0.0.1:7411    127.0.0.1:50111    ESTABLISHED    40\r\n  TCP    127.0.0.1:50111    127.0.0.1:7411    ESTABLISHED    912\r\n";
  assert.deepEqual([pidOf(table, 50111, 7411), pidOf(table, 50112, 7411), pidOf("", 1, 2)], [912, null, null]);
  const list = '"explorer.exe","1204","Console","1","98.304 K"\r\n"explorer.exe","7000","RDP-Tcp#3","2","88,000 K"\r\n';
  assert.deepEqual([sessionOf(list, 7000), sessionOf(list, 1204), sessionOf(list, 5)], [2, 1, null]);
  assert.equal(sessionOf("INFO: No tasks are running which match the specified criteria.", 7000), null);
});

test("Linux: il proprietario si trova anche da un altro indirizzo locale o da un socket IPv6", () => {
  assert.equal(uidOf("0: 0200007F:D431 0100007F:1CF3 01 0:0 0:0 0 1000 0", 0xd431, 0x1cf3, "127.0.0.2"), 1000);
  assert.equal(uidOf("0: 0000000000000000FFFF00000100007F:D431 0000000000000000FFFF00000100007F:1CF3 01 0:0 0:0 0 1001 0", 0xd431, 0x1cf3), 1001);
  assert.equal(uidOf("0: 0200007F:D431 0100007F:1CF3 01 0:0 0:0 0 1000 0", 0xd431, 0x1cf3), null);
});

test("schede di questo computer: solo cifre plausibili", async () => {
  for (const g of await readGpus()) assert.ok(g.name && g.totalMiB > 0 && (g.usedMiB === null || (g.usedMiB >= 0 && g.usedMiB <= g.totalMiB)), JSON.stringify(g));
});

test("un altro programma dello stesso utente è sempre accettato, a ogni connessione", async (t) => {
  const s = await studio(t, {}), n = 25;
  const code = `const http=require("http");const one=()=>new Promise((r)=>http.get("${s.base}/api/status",{agent:false},(x)=>{x.resume();r(x.statusCode)}).on("error",(e)=>r(e.code)));(async()=>{const a=Date.now(),first=await one(),b=Date.now(),rest=[];for(let i=0;i<${n};i++)rest.push(await one());const c=Date.now(),many=await Promise.all(Array.from({length:${n}},one));console.log(JSON.stringify({codes:[...new Set([first,...rest,...many])],firstMs:b-a,eachMs:(c-b)/${n}}))})()`;
  const p = spawn(process.execPath, ["-e", code]);
  let out = "", err = "";
  p.stdout.on("data", (d) => { out += d; }); p.stderr.on("data", (d) => { err += d; });
  await new Promise((r) => p.once("close", r));
  t.diagnostic(out.trim());
  assert.deepEqual(JSON.parse(out || JSON.stringify(err)).codes, [200]);
});
