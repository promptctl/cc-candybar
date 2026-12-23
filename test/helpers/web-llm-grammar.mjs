// WebLLM's own grammar engine, xgrammar, for checking a decoding grammar in
// Node against the matcher that constrains Qwen in the browser.
// [LAW:locality-or-seam] exception: WebLLM bundles xgrammar as a private
// CommonJS module and exports none of it. This runs that module's text from
// the installed bundle, with no Node globals, so its WebAssembly loads as it
// does in a browser. A WebLLM upgrade that moves the module fails here,
// naming the marker it could not find.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import vm from "node:vm";

const bundle = createRequire(import.meta.url).resolve("@mlc-ai/web-llm/lib/index.js");
const text = readFileSync(bundle, "utf8");
const first = "var lib$3 = {exports: {}};";
const last = "var libExports$1 = requireLib$1();";
const start = text.indexOf(first);
const end = text.indexOf(last);
if (start < 0 || end < start) throw new Error(`xgrammar is no longer between ${first} and ${last} in ${bundle}`);
// The browser globals xgrammar reads.
const browser = ["WebAssembly", "TextDecoder", "TextEncoder", "URL", "atob", "console", "performance"];
const xgrammar = vm.runInContext(
  text.slice(start, end + last.length) + "\nlibExports$1",
  vm.createContext(Object.fromEntries(browser.map((name) => [name, Reflect.get(globalThis, name)]))),
);
if (typeof xgrammar.Testings?.isGrammarAcceptString !== "function")
  throw new Error("The module at " + first + " in " + bundle + " is not xgrammar");

/** Whether the grammar accepts the whole text. @param {string} grammar @param {string} text */
export const accepts = (grammar, text) => xgrammar.Testings.isGrammarAcceptString(grammar, text);
