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

// [LAW:one-source-of-truth] A poster link must resolve to the same stylesheet
// in the preview and the exported server, whose origin is chosen at launch.
/** @param {string | null | undefined} rel @param {string | null | undefined} href */
export function linksPosterStylesheet(rel, href, from = "/") {
  const address = href?.replace(/[\t\n\r]/g, "").trim();
  return !!address && rel?.trim().toLowerCase() === "stylesheet" &&
    !URL.canParse(address) && !/^[\\/]{2}/.test(address) &&
    pathname(route(address, from)) === posterStylesheet;
}

// [LAW:parse-dont-validate] Keep the accepted source verbatim so parsing an
// edit can establish that it is a page without reformatting the user's file.
/** @param {string} source */
export function parsePage(source) {
  let unfinished = false;
  const document = parse(source, {
    sourceCodeLocationInfo: true,
    onParseError: ({ code }) => { if (code.startsWith("eof-")) unfinished = true; },
  });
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
