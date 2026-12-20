import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import type { Readable, Writable } from "node:stream";
import { context } from "esbuild";
import { ANSWER, BINDING, LANDING, type Command } from "../browser/runner-wire";
import { devtoolsPipe, type DevtoolsMessage } from "./devtools-pipe";
import { quotedInFailure, testDir, untilTestEnds } from "./test-end";

const chrome =
  process.env.CHROME_BIN ??
  (process.platform === "darwin"
    ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
    : "/usr/bin/google-chrome");

export const describeChrome =
  process.env.CHROME_BIN || process.env.CI || fs.existsSync(chrome)
    ? describe
    : describe.skip;

// A page the tier opens: the document around its script, read from the
// directory it is served from, the query it is opened with, and the size of
// Chrome's window (Chrome's own default when absent).
export type Page = {
  html: (site: string) => string;
  query: string;
  size?: { width: number; height: number };
};

type Remote = { value?: unknown; type: string; description?: string };
type Exception = { text: string; exception?: Remote };
type Evaluated = { result: Remote; exceptionDetails?: Exception };

// The page's events the runner reads, by their DevTools Protocol names.
type PageEvent =
  | { method: "Page.loadEventFired" }
  | { method: "Runtime.consoleAPICalled"; params: { type: string; args: Remote[] } }
  | { method: "Runtime.exceptionThrown"; params: { exceptionDetails: Exception } }
  | { method: "Runtime.bindingCalled"; params: { name: string; payload: string; executionContextId: number } };

// [LAW:single-enforcer] The one Chrome command line the tier runs, and the
// one place a page is opened and driven. Chrome runs in real time, so a page
// gets the browser's own rendering update between its tasks: its observers
// deliver and its animation frames are display frames. The page's run is
// awaited until it settles or its test ends, and its settled text is the
// answer. The logged time splits a cold start from a run.
export async function runChrome(site: string, page: Page): Promise<string> {
  const run = expect.getState().currentConcurrentTestName?.();
  const started = Date.now();
  fs.writeFileSync(path.join(site, "page.html"), page.html(site));
  const profile = testDir("ccb-chrome-");
  // [LAW:nothing-unseen] What the page logged and threw, with the runner's
  // own steps, and what Chrome said on stderr, each quoted when the test
  // fails. A wait names what it waits for in the page's log, so a run its
  // test's end cut off says where it stood.
  const log: string[] = [];
  const stderr: string[] = [];
  quotedInFailure("the Chrome page's console", { mark: () => log.length, since: (mark) => log.slice(mark) });
  quotedInFailure("Chrome's stderr", { mark: () => stderr.length, since: (mark) => stderr.slice(mark) });
  const server = await context({});
  try {
    const { port } = await server.serve({ servedir: site, host: "127.0.0.1", port: 0 });
    const landed = await untilTestEnds(async (ended) => {
      const browser = spawn(
        chrome,
        [
          "--headless",
          "--remote-debugging-pipe",
          "--force-device-scale-factor=1",
          "--disable-gpu",
          "--no-first-run",
          "--user-data-dir=" + profile,
          ...(page.size ? [`--window-size=${page.size.width},${page.size.height}`] : []),
          "about:blank",
        ],
        { stdio: ["ignore", "ignore", "pipe", "pipe", "pipe"], signal: ended },
      );
      // Chrome has let go of its profile once it exits, and a launch that
      // failed never held it. Its streams can outlive it: a helper it starts,
      // such as its updater, inherits its stderr.
      const exited = new Promise<void>((resolve) => {
        browser.on("exit", () => resolve());
        browser.on("error", (error) => {
          stderr.push(error.message);
          if (browser.pid === undefined) resolve();
        });
      });
      browser.stderr!.setEncoding("utf8").on("data", (chunk: string) => stderr.push(...chunk.trimEnd().split("\n")));
      try {
        return await drive(
          devtoolsPipe(browser.stdio[3] as Writable, browser.stdio[4] as Readable),
          `http://127.0.0.1:${port}/page.html${page.query}`,
          log,
        );
      } finally {
        browser.kill();
        await exited;
        for (const stream of browser.stdio) stream?.destroy();
      }
    }, () => "the Chrome page to land; it last said:\n" + log.slice(-8).join("\n"));
    console.info(`headless Chrome run took ${Date.now() - started} ms (${run})`);
    return landed;
  } finally {
    await server.dispose();
  }
}

// Opens the page in Chrome's first tab, answers the commands it sends, and
// awaits its landing.
async function drive(devtools: ReturnType<typeof devtoolsPipe>, url: string, log: string[]): Promise<string> {
  const { targetInfos } = (await devtools.send("Target.getTargets")) as { targetInfos: { targetId: string; type: string }[] };
  const { targetId } = targetInfos.find((target) => target.type === "page")!;
  const { sessionId } = (await devtools.send("Target.attachToTarget", { targetId, flatten: true })) as { sessionId: string };
  const tab = (method: string, params: object = {}) => devtools.send(method, params, sessionId);
  const loaded = Promise.withResolvers<void>();
  devtools.listen((message: DevtoolsMessage) => {
    if (message.sessionId !== sessionId) return;
    const event = message as PageEvent;
    switch (event.method) {
      case "Page.loadEventFired":
        return loaded.resolve();
      case "Runtime.consoleAPICalled":
        return void log.push(`${event.params.type}: ` + event.params.args.map((arg) => arg.value ?? arg.description).join(" "));
      case "Runtime.exceptionThrown":
        return void log.push("uncaught: " + explained(event.params.exceptionDetails));
      case "Runtime.bindingCalled":
        return void answer(JSON.parse(event.params.payload) as Command, event.params.executionContextId).catch((error: Error) =>
          log.push("runner: could not answer the page: " + error.message),
        );
    }
  });
  // A command's answer goes back to the page that asked. A command Chrome
  // refuses fails in the page, at the phase that sent it.
  async function answer({ id, method, params }: Command, contextId: number) {
    const [error, result] = await tab(method, params).then((result) => [null, result], (error: Error) => [error.message, null]);
    await tab("Runtime.evaluate", { expression: `${ANSWER}(${id}, ${JSON.stringify(error)}, ${JSON.stringify(result)})`, contextId });
  }
  await tab("Runtime.enable");
  await tab("Page.enable");
  await tab("Runtime.addBinding", { name: BINDING });
  // The page is the focused window, as a visitor's is, so focus moves and
  // the events it fires reach the page.
  await tab("Emulation.setFocusEmulationEnabled", { enabled: true });
  log.push("runner: opening " + url);
  const { errorText } = (await tab("Page.navigate", { url })) as { errorText?: string };
  if (errorText) throw Error(`Chrome could not open ${url}: ${errorText}`);
  await loaded.promise;
  log.push("runner: loaded; awaiting the page's landing");
  const landing = (await tab("Runtime.evaluate", { expression: LANDING, awaitPromise: true, returnByValue: true })) as Evaluated;
  if (landing.exceptionDetails) throw Error(`The page at ${url} failed: ${explained(landing.exceptionDetails)}`);
  if (typeof landing.result.value !== "string")
    throw Error(`The page at ${url} landed no text: its landing is ${landing.result.description ?? landing.result.type}`);
  return landing.result.value;
}

const explained = (details: Exception) => details.exception?.description ?? details.text;
