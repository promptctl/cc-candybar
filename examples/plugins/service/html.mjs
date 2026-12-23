// The kit builds this module with its parser so the exported server runs offline.
import { parse } from "parse5";
export const posterStylesheet = "/poster.css";
// The host every project's pages are served from, in the preview and the kit.
export const origin = "https://afterglow.local";

// [LAW:one-source-of-truth] Resolve document links the same way for the
// preview, the service and edit validation.
export function route(href, from = "/") {
  const base = from.startsWith("/") ? new URL(from, origin).href : origin;
  if (!URL.canParse(href, base)) return href;
  const url = new URL(href, base);
  return url.origin === origin ? url.pathname + url.search + url.hash : href;
}

export const pathname = (location) => location.split(/[?#]/, 1)[0];

// [LAW:one-source-of-truth] A poster link must resolve to the same stylesheet
// in the preview and the exported server, whose origin is chosen at launch.
/** @param {string | null | undefined} rel @param {string | null | undefined} href */
export function linksPosterStylesheet(rel, href, from = "/") {
  const address = href?.replace(/[\t\n\r]/g, "").trim();
  return !!address && rel?.trim().toLowerCase() === "stylesheet" &&
    !URL.canParse(address) && !/^[\\/]{2}/.test(address) &&
    pathname(route(address, from)) === posterStylesheet;
}

// [LAW:one-source-of-truth] The edit check and the review read a document
// as the sandboxed preview shows it, where scripts never run.
/** @param {string} source @param {(error: { code: string }) => void} [onParseError] */
const parseDocument = (source, onParseError) =>
  parse(source, { scriptingEnabled: false, sourceCodeLocationInfo: true, onParseError });

/** @returns {any[]} */
const descendants = (node) => [node, ...(node.childNodes ?? []).flatMap(descendants)];

// The parser drops a second document's doctype and merges its body into
// the first. A doctype outside every node the tree kept is one it dropped.
/** @param {string} source @param {any} document */
function droppedDoctype(source, document) {
  const kept = descendants(document).flatMap((node) => {
    const location = node.sourceCodeLocation;
    return location ? [node.tagName ? location.startTag : location] : [];
  });
  return [...source.matchAll(/<!doctype/gi)].some(({ index }) =>
    !kept.some((range) => range.startOffset <= index && index < range.endOffset));
}

// [LAW:parse-dont-validate] Keep the accepted source verbatim so parsing an
// edit can establish that it is a page without reformatting the user's file.
/** @param {string} source */
export function parsePage(source) {
  let unfinished = false;
  const document = parseDocument(source, ({ code }) => { if (code.startsWith("eof-")) unfinished = true; });
  if (droppedDoctype(source, document))
    throw new Error("Qwen returned more than one HTML document. The file is unchanged.");
  const html = document.childNodes.find((node) => node.tagName === "html");
  const head = html?.childNodes.find((node) => node.tagName === "head");
  const body = html?.childNodes.find((node) => node.tagName === "body");
  const stylesheet = head?.childNodes.some((node) => {
    if (node.tagName !== "link") return false;
    const attribute = (name) => node.attrs.find((attr) => attr.name === name)?.value;
    return attribute("disabled") === undefined &&
      linksPosterStylesheet(attribute("rel"), attribute("href"));
  });
  const end = body?.sourceCodeLocation?.endTag ?? html?.sourceCodeLocation?.endTag;
  if (!/^<!doctype\s+html\s*>/i.test(source) || !stylesheet || !end || unfinished)
    throw new Error("Qwen did not return a complete HTML page with poster.css. The file is unchanged.");
  return { source };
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
  visit(parseDocument(html), []);
  return { elements, styles: [...sheets, ...inline].join("\n") };
}
