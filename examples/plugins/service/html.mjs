// The kit builds this module with its parser so the exported server runs offline.
import parser from "parse5/lib/parser/index.js";
import Tokenizer from "parse5/lib/tokenizer/index.js";

// parse5 6 ships no types for its parser class.
/** @type {new (options: object) => { parse(source: string): any, _processInputToken(token: { type: string }): void }} */
const Parser = /** @type {any} */ (parser);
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

// The parser ignores every doctype after the first and merges a second
// document's body into the first, leaving no trace in the tree. So count
// doctype tokens as the parser receives them: text that only looks like a
// doctype, in a script, a title, a comment or an attribute, is no token.
// [LAW:locality-or-seam] exception: parse5 6 has no public token hook, so
// this overrides its token entry point. package.json pins the version.
class DocumentParser extends Parser {
  doctypes = 0;
  /** @override @param {{ type: string }} token */
  _processInputToken(token) {
    if (token.type === Tokenizer.DOCTYPE_TOKEN) this.doctypes++;
    super._processInputToken(token);
  }
}

// [LAW:one-source-of-truth] The edit check and the review read a document
// as the sandboxed preview shows it, where scripts never run.
/** @param {string} source @param {(error: { code: string }) => void} [onParseError] */
function parseDocument(source, onParseError) {
  const parser = new DocumentParser({ scriptingEnabled: false, sourceCodeLocationInfo: true, onParseError });
  return { document: parser.parse(source), doctypes: parser.doctypes };
}

// [LAW:parse-dont-validate] Keep the accepted source verbatim so parsing an
// edit can establish that it is a page without reformatting the user's file.
/** @param {string} source */
export function parsePage(source) {
  let unfinished = false;
  const { document, doctypes } = parseDocument(source, ({ code }) => { if (code.startsWith("eof-")) unfinished = true; });
  if (doctypes > 1)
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
 * @typedef {{ elements: Element[], styles: string, data: Record<string, string> }} Page
 */

// Script, style and template content is never shown, so it is no element's
// text. The page's styles are its <style> text, then its style attributes,
// which win the cascade over it. A text/plain script is a data block, which
// no browser runs: the page carries its text by id, the first block of an
// id winning, as the player finds it.
/** @param {string} html @returns {Page} */
export function readPage(html) {
  /** @type {Element[]} */
  const elements = [];
  const sheets = [];
  const inline = [];
  /** @type {Record<string, string>} */
  const data = {};
  /** @param {any} node @param {Element[]} ancestors @returns {string} */
  function visit(node, ancestors) {
    if (node.nodeName === "#text") return node.value;
    if (node.nodeName === "#comment" || node.nodeName === "#documentType") return "";
    if (node.tagName === "style") sheets.push(node.childNodes.map((child) => child.value).join(""));
    if (node.tagName === "script") {
      const attribute = (/** @type {string} */ name) => node.attrs.find((/** @type {any} */ attr) => attr.name === name)?.value;
      const id = attribute("id");
      if (id && !Object.hasOwn(data, id) && attribute("type")?.trim().toLowerCase() === "text/plain")
        data[id] = node.childNodes.map((/** @type {any} */ child) => child.value).join("");
    }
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
  visit(parseDocument(html).document, []);
  return { elements, styles: [...sheets, ...inline].join("\n"), data };
}
