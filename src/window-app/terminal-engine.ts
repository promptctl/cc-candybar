import type { WindowEngineFactory } from "../bar-window/page-engine.js";
import { changesTo, serveViews } from "./renderer-link.js";

declare const terminalEncoding: Pick<
  typeof globalThis,
  "TextDecoder" | "TextEncoder"
>;
declare const CandybarRenderer: { windowEngineOf: WindowEngineFactory };
declare function terminalLog(message: string): void;

// [LAW:effects-at-boundaries] JavaScriptCore provides the language, but no
// browser globals. Install the portable renderer's dependencies before it loads.
function openTerminal(
  send: (line: string) => void,
  notify: (text: string, done: () => void) => void,
  monotonic: () => number,
  ended: (reason: string) => void,
  threadCpuMs?: () => number | null,
) {
  const changes = changesTo(
    (text) => new Promise((done) => notify(text, () => done(""))),
    terminalLog,
  );
  const engine = CandybarRenderer.windowEngineOf({
    send,
    monotonic,
    threadCpuMs,
    warn: terminalLog,
    ended,
    changed: changes.changed,
  });
  return { receive: engine.receive, query: serveViews(engine, changes.watch) };
}

Object.assign(globalThis, {
  TextDecoder: terminalEncoding.TextDecoder,
  TextEncoder: terminalEncoding.TextEncoder,
  console: { warn: terminalLog, error: terminalLog },
  openTerminal,
});
