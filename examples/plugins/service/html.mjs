// The kit builds this module with its parser so the exported server runs offline.
import parse5 from "parse5";

export const posterStylesheet = "/poster.css";
// The host every project's pages are served from, in the preview and the kit.
export const origin = "https://afterglow.local";

// [LAW:one-source-of-truth] Resolve document links the same way for the
// preview and the service.
export function route(href, from = "/") {
  const base = from.startsWith("/") ? new URL(from, origin).href : origin;
  if (!URL.canParse(href, base)) return href;
  const url = new URL(href, base);
  return url.origin === origin ? url.pathname + url.search + url.hash : href;
}

export function pathname(location) {
  const path = location.split(/[?#]/, 1)[0];
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

// The preview embeds project assets. The exported server sends the same
// bytes as separate resources with the same media types.
export function contentType(path) {
  if (path === "/health" || path.endsWith(".json")) return "application/json";
  if (/\.m?js$/i.test(path)) return "text/javascript";
  if (path.endsWith(".css")) return "text/css";
  if (path.endsWith(".svg")) return "image/svg+xml";
  if (path.endsWith(".txt")) return "text/plain";
  return "text/html";
}

/**
 * One element of a page, with the text it shows and the elements it is
 * inside, outermost first.
 * @typedef {{ tag: string, attrs: Record<string, string>, text: string, ancestors: Element[] }} Element
 * @typedef {{ elements: Element[], styles: string }} Page
 */

// Script, style and template content is never shown, so it is no element's
// text. The page's styles are its <style> text, then its style attributes,
// which win the cascade over it.
/** @param {string} html @returns {Page} */
export function readPage(html) {
  /** @type {Element[]} */
  const elements = [];
  const sheets = [];
  const inline = [];
  /** @param {any} node @param {Element[]} ancestors @returns {string} */
  function visit(node, ancestors) {
    if (node.nodeName === "#text") return node.value;
    if (node.nodeName === "#comment" || node.nodeName === "#documentType") return "";
    if (node.tagName === "style") sheets.push(node.childNodes.map((child) => child.value).join(""));
    if (["script", "style", "template"].includes(node.tagName)) return "";
    if (!node.tagName) return shown(node, ancestors);
    const attrs = Object.fromEntries(node.attrs.map((attr) => [attr.name, attr.value]));
    if (attrs.style) inline.push(attrs.style);
    /** @type {Element} */
    const element = { tag: node.tagName, attrs, text: "", ancestors };
    elements.push(element);
    element.text = shown(node, [...ancestors, element]);
    return element.text;
  }
  /** @param {any} node @param {Element[]} ancestors */
  const shown = (node, ancestors) =>
    node.childNodes.map((child) => visit(child, ancestors)).join("").replace(/\s+/g, " ").trim();
  visit(parse5.parse(html), []);
  return { elements, styles: [...sheets, ...inline].join("\n") };
}
