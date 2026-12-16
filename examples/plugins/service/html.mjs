// The kit builds this module with its parser so the exported server runs offline.
import { parse } from "parse5";
export { parse };
export const posterStylesheet = "/poster.css";

// [LAW:one-source-of-truth] Resolve document links the same way for the
// preview, the service and edit validation.
export function route(href, from = "/") {
  const origin = "https://afterglow.local";
  const base = from.startsWith("/") ? new URL(from, origin).href : origin;
  if (!URL.canParse(href, base)) return href;
  const url = new URL(href, base);
  return url.origin === origin ? url.pathname + url.search + url.hash : href;
}

export const pathname = (location) => location.split(/[?#]/, 1)[0];

// [LAW:one-source-of-truth] Accept the same stylesheet link the preview inlines.
/** @param {string | null | undefined} rel @param {string | null | undefined} href */
export function linksPosterStylesheet(rel, href, from = "/") {
  return !!href && rel?.trim().toLowerCase() === "stylesheet" &&
    pathname(route(href, from)) === posterStylesheet;
}

// [LAW:parse-dont-validate] Keep the accepted source verbatim so parsing an
// edit can establish that it is a page without reformatting the user's file.
/** @param {string} source */
export function parsePage(source) {
  const document = parse(source, { sourceCodeLocationInfo: true });
  const html = document.childNodes.find((node) => node.tagName === "html");
  const head = html?.childNodes.find((node) => node.tagName === "head");
  const body = html?.childNodes.find((node) => node.tagName === "body");
  const stylesheet = head?.childNodes.some((node) => {
    if (node.tagName !== "link") return false;
    const attribute = (name) => node.attrs.find((attr) => attr.name === name)?.value;
    return linksPosterStylesheet(attribute("rel"), attribute("href"));
  });
  const end = body?.sourceCodeLocation?.endTag ?? html?.sourceCodeLocation?.endTag;
  if (!/^<!doctype\s+html\s*>/i.test(source) || !stylesheet || !end)
    throw new Error("Qwen did not return a complete HTML page with poster.css. The file is unchanged.");
  return { source };
}
