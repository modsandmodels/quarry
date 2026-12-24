import http from "node:http";
import https from "node:https";

/**
 * A GET for large files. Node's own fetch speaks HTTP/2 with a 64 KB window, which holds a fast line down to a few MB/s;
 * this one lets the system size the window. Private headers stay with the first host when a reply leads to another.
 */
export async function getFile(url: string, headers: Record<string, string>, signal: AbortSignal): Promise<http.IncomingMessage> {
  let at = new URL(url), send = headers;
  for (let hops = 0; hops < 6; hops++) {
    const r = await new Promise<http.IncomingMessage>((resolve, reject) => {
      const q = (at.protocol === "https:" ? https : http).get(at, { headers: send, signal, agent: false }, resolve);
      q.once("error", reject);
    });
    const to = [301, 302, 303, 307, 308].includes(r.statusCode!) ? r.headers.location : undefined;
    if (!to) return r;
    r.destroy();
    const next = new URL(to, at);
    if (next.protocol !== at.protocol && next.protocol !== "https:") throw new Error("Reindirizzamento non sicuro.");
    if (next.origin !== at.origin) { const { authorization: _, ...open } = send; send = open; }
    at = next;
  }
  throw new Error("Troppi reindirizzamenti.");
}
