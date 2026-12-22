import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import type { Readable, Writable } from "node:stream";
import { context } from "esbuild";
import { ANSWER, BINDING, LANDING, type Answer, type Command } from "../browser/runner-wire";
import { devtoolsPipe, type DevtoolsEvent } from "./devtools-pipe";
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
  webgl?: boolean;
  size?: { width: number; height: number };
};

type Remote = { value?: unknown; type: string; description?: string };
type Exception = { text: string; exception?: Remote };
type Evaluated = { result: Remote; exceptionDetails?: Exception };

// [LAW:parse-dont-validate] exception: Chrome is the protocol's one writer,
// so the runner reads its answers and events in the shapes the protocol
// documents. One of another shape fails at the read that uses it, inside
// the run its test reports.
// The page's events the runner reads, by their DevTools Protocol names.
type PageEvent =
  | { method: "Page.lifecycleEvent"; params: { name: string; loaderId: string } }
  | { method: "Runtime.consoleAPICalled"; params: { type: string; args: Remote[] } }
  | { method: "Runtime.exceptionThrown"; params: { exceptionDetails: Exception } }
  | { method: "Runtime.bindingCalled"; params: { name: string; payload: string; executionContextId: number } }
  | { method: "Log.entryAdded"; params: { entry: { level: string; source: string; text: string; url?: string } } }
  | { method: "Inspector.targetCrashed"; params: object };

// [LAW:nothing-unseen] Lines a failing test quotes under `what`: those
// added since the test registered them.
function quoted(what: string) {
  const lines: string[] = [];
  quotedInFailure(what, { mark: () => lines.length, since: (mark) => lines.slice(mark) });
  return lines;
}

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
  // What the page logged and threw, with the runner's own steps and what
  // Chrome reported for it, and what Chrome wrote, each quoted when the test
  // fails. A wait names what it waits for in the page's log, so a run its
  // test's end cut off says where it stood.
  const log = quoted("the Chrome page's console");
  const output = quoted("Chrome's output");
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
          // [LAW:effects-at-boundaries] The Linux test host has no GPU.
          // Request Chromium's software GLES driver for this local fixture.
          ...(!page.webgl ? ["--disable-gpu"] : process.platform === "linux"
            ? ["--use-gl=angle", "--use-angle=swiftshader"] : []),
          "--no-first-run",
          "--user-data-dir=" + profile,
          ...(page.size ? [`--window-size=${page.size.width},${page.size.height}`] : []),
          "about:blank",
        ],
        { stdio: ["ignore", "pipe", "pipe", "pipe", "pipe"], signal: ended },
      );
      // Chrome's helpers inherit its output and can still write into the
      // profile after the browser process exits. A stream closes once every
      // process holding it has exited, so Chrome has let go of its profile
      // once its streams close, and a launch that failed closes them too.
      const closed = new Promise((resolve) => browser.on("close", resolve));
      browser.on("error", (error) => output.push(error.message));
      for (const stream of [browser.stdout!, browser.stderr!])
        stream.setEncoding("utf8").on("data", (chunk: string) => output.push(...chunk.trimEnd().split("\n")));
      try {
        return await drive(
          devtoolsPipe(browser.stdio[3] as Writable, browser.stdio[4] as Readable),
          `http://127.0.0.1:${port}/page.html${page.query}`,
          log,
        );
      } finally {
        browser.kill();
        await closed;
      }
    }, () => "the Chrome page to land; it last said:\n" + log.slice(-8).join("\n"));
    console.info(`headless Chrome run took ${Date.now() - started} ms (${run})`);
    return landed;
  } finally {
    await server.dispose();
  }
}

// [LAW:no-ambient-temporal-coupling] The run ends with the session it runs
// on. Every wait of the page's opening and landing, events included, ends
// when Chrome's session ends, and a renderer that crashes or an answer that
// cannot reach the page that asked ends the session. So the runner's release
// always follows Chrome's end, never a wait it left behind.
async function drive(devtools: ReturnType<typeof devtoolsPipe>, url: string, log: string[]): Promise<string> {
  const ended = devtools.ended.then((reason): never => {
    throw reason;
  });
  return Promise.race([ended, open(devtools, url, log)]);
}

// Opens the page in a tab of its own, answers the commands it sends, and
// awaits its landing.
async function open(
  devtools: ReturnType<typeof devtoolsPipe>,
  url: string,
  log: string[],
): Promise<string> {
  const { targetId } = (await devtools.send("Target.createTarget", { url: "about:blank" })) as { targetId: string };
  const { sessionId } = (await devtools.send("Target.attachToTarget", { targetId, flatten: true })) as { sessionId: string };
  const tab = (method: string, params: object = {}) => devtools.send(method, params, sessionId);
  // [LAW:no-ambient-temporal-coupling] A document's load is known by the
  // loader that navigated to it, so neither the blank tab's load nor a
  // frame's stands in for the page's, whichever order they arrive in.
  const loads = new Map<string, PromiseWithResolvers<void>>();
  const load = (loaderId: string) => loads.get(loaderId) ?? loads.set(loaderId, Promise.withResolvers()).get(loaderId)!;
  devtools.listen((message: DevtoolsEvent) => {
    // The browser's own events and other targets' are not this page's.
    if (message.sessionId !== sessionId) return;
    const event = message as PageEvent;
    switch (event.method) {
      case "Page.lifecycleEvent":
        return void (event.params.name === "load" && load(event.params.loaderId).resolve());
      case "Runtime.consoleAPICalled":
        return void log.push(`${event.params.type}: ` + event.params.args.map((arg) => arg.description ?? String(arg.value)).join(" "));
      case "Runtime.exceptionThrown":
        return void log.push("uncaught: " + explained(event.params.exceptionDetails));
      case "Log.entryAdded":
        return void log.push(`chrome ${event.params.entry.level} (${event.params.entry.source}): ${event.params.entry.text} ${event.params.entry.url ?? ""}`.trimEnd());
      case "Inspector.targetCrashed":
        return devtools.end(Error(`The page at ${url} crashed`));
      case "Runtime.bindingCalled":
        return void answer(JSON.parse(event.params.payload) as Command, event.params.executionContextId).catch(devtools.end);
    }
  });
  // A command's answer goes back to the page that asked. A command Chrome
  // refuses fails in the page, at the phase that sent it. An answer that
  // cannot reach the page fails the run.
  async function answer({ id, method, params }: Command, executionContextId: number) {
    const reply: Answer = await tab(method, params).then((result) => [id, null, result], (error: Error) => [id, error.message, null]);
    const delivered = (await tab("Runtime.callFunctionOn", {
      functionDeclaration: `function (...answer) { globalThis[${JSON.stringify(ANSWER)}](...answer); }`,
      executionContextId,
      arguments: reply.map((value) => ({ value })),
    })) as Evaluated;
    if (delivered.exceptionDetails)
      throw Error(`The page could not take the answer to ${method}: ${explained(delivered.exceptionDetails)}`);
  }
  await tab("Runtime.enable");
  await tab("Page.enable");
  await tab("Log.enable");
  await tab("Inspector.enable");
  await tab("Page.setLifecycleEventsEnabled", { enabled: true });
  await tab("Runtime.addBinding", { name: BINDING });
  // The page is the focused window, as a visitor's is, so focus moves and
  // the events it fires reach the page.
  await tab("Emulation.setFocusEmulationEnabled", { enabled: true });
  log.push("runner: opening " + url);
  const { errorText, loaderId } = (await tab("Page.navigate", { url })) as { errorText?: string; loaderId: string };
  if (errorText) throw Error(`Chrome could not open ${url}: ${errorText}`);
  await load(loaderId).promise;
  log.push("runner: loaded; awaiting the page's landing");
  const landing = (await tab("Runtime.evaluate", { expression: LANDING, awaitPromise: true, returnByValue: true })) as Evaluated;
  if (landing.exceptionDetails) throw Error(`The page at ${url} failed: ${explained(landing.exceptionDetails)}`);
  if (typeof landing.result.value !== "string")
    throw Error(`The page at ${url} landed no text: its landing is ${landing.result.description ?? landing.result.type}`);
  return landing.result.value;
}

const explained = (details: Exception) => details.exception?.description ?? details.text;
