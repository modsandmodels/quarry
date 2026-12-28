import { marked } from "marked";

const KEEP = new Set(["H1", "H2", "H3", "H4", "H5", "H6", "P", "UL", "OL", "LI", "STRONG", "B", "EM", "I", "DEL", "CODE", "PRE", "BLOCKQUOTE", "TABLE", "THEAD", "TBODY", "TR", "TH", "TD", "HR", "BR", "A", "SUP", "SUB", "KBD", "DL", "DT", "DD", "DETAILS", "SUMMARY"]);
const DROP = new Set(["SCRIPT", "STYLE", "TEMPLATE", "IFRAME", "OBJECT", "EMBED", "SVG", "MATH", "NOSCRIPT", "FORM", "INPUT", "BUTTON", "SELECT", "TEXTAREA", "VIDEO", "AUDIO", "IMG", "PICTURE", "LINK", "META", "TITLE", "HEAD"]);

/**
 * A stranger's Markdown, which may hold any HTML. It is read in a document that runs nothing, and copied here element
 * by element: only the names above, and no attribute but a web address.
 */
export function markdown(text: string, base: string): DocumentFragment {
  const from = new DOMParser().parseFromString(marked.parse(text, { async: false, gfm: true }), "text/html"), out = document.createDocumentFragment();
  const copy = (node: Node, to: Node, depth: number) => {
    for (const c of node.childNodes) {
      if (c.nodeType === Node.TEXT_NODE) { to.appendChild(document.createTextNode(c.textContent!)); continue; }
      if (!(c instanceof Element) && c.nodeType !== Node.ELEMENT_NODE) continue;
      const e = c as Element, tag = e.tagName.toUpperCase();
      if (DROP.has(tag) || depth > 60) continue;
      // Labels set apart by their style alone would run into each other.
      if (/^(SPAN|A)$/.test(tag) && e.hasAttribute("style") && to.lastChild && !/\s$/.test(to.lastChild.textContent!)) to.appendChild(document.createTextNode(" "));
      if (!KEEP.has(tag) || (tag === "DETAILS" && !e.querySelector(":scope > summary"))) { // without a title the browser would write its own
        copy(e, to, depth + 1);
        if (/^(DIV|SECTION|ARTICLE|HEADER|FOOTER|CENTER)$/.test(tag) && to.lastChild?.nodeType === Node.TEXT_NODE && to.lastChild.textContent!.trim()) to.appendChild(document.createElement("br"));
        continue;
      }
      const made = document.createElement(tag);
      if (tag === "DETAILS" && e.hasAttribute("open")) made.setAttribute("open", "");
      if (tag === "A") {
        const u = URL.parse(e.getAttribute("href") ?? "", base);
        if (u?.protocol === "https:" && !(e.getAttribute("href") ?? "").startsWith("#")) { const a = made as HTMLAnchorElement; a.href = u.href; a.target = "_blank"; a.rel = "noreferrer"; }
      }
      copy(e, made, depth + 1);
      if (made.textContent!.trim() || tag === "BR" || tag === "HR" || tag === "TD" || tag === "TH") to.appendChild(made);
    }
  };
  copy(from.body, out, 0);
  return out;
}
