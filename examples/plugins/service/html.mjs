// The kit builds this module with its parser so the exported server runs offline.
import { parse } from "parse5";
export { parse };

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

// [LAW:parse-dont-validate] A model's response is saved only when the HTML
// parser found a document ending and the stylesheet the project depends on.
export function isCompletePage(source) {
  if (!/^<!doctype\s+html\s*>/i.test(source)) return false;
  const document = parse(source, { sourceCodeLocationInfo: true });
  const html = document.childNodes.find((node) => node.tagName === "html");
  const head = html?.childNodes.find((node) => node.tagName === "head");
  const body = html?.childNodes.find((node) => node.tagName === "body");
  const stylesheet = head?.childNodes.some((node) =>
    node.tagName === "link" &&
    node.attrs.some((attr) => attr.name === "rel" && attr.value.toLowerCase() === "stylesheet") &&
    node.attrs.some((attr) =>
      attr.name === "href" && pathname(route(attr.value)) === "/poster.css"
    )
  );
  return Boolean(stylesheet && (body?.sourceCodeLocation?.endTag || html?.sourceCodeLocation?.endTag));
}
