import { execFile, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import { createServer } from "node:http";
import { promisify } from "node:util";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import { WebSocket } from "ws";
import { qwenModels } from "../../site/activity";
import { atTestEnd, eventually, quotedInFailure, testAnswer, testChanges, testDir } from "../helpers/test-end";
import { ROOT, buildSite, probed, withoutLandscape } from "../helpers/pages-site";
import type { TerminalPacket } from "../../site/terminal-wire";

jest.setTimeout(60_000);

test("the deploy's LANDSCAPE_DIR is the live bar's link to the explorer, and a path outside the page is refused", async () => {
  const out = testDir("ccb-site-");
  buildSite([out], { LANDSCAPE_DIR: "landscape", GITHUB_SHA: "709f8b8c7c0f0000" });
  const deployed = (file: string) => fs.readFileSync(path.join(out, file), "utf8");
  for (const file of ["style.css", "xterm.css", "guide.js", "transport.js"])
    expect(deployed("index.html")).toContain(file + "?v=709f8b8c7c0f");
  expect(deployed("index.html")).toContain('href="./motion.html"');
  // [LAW:verifiable-goals] Each public entry to the study must reach the
  // page whose assets were built for this revision.
  expect(deployed("index.html")).toContain('href="./shatter.html"');
  expect(deployed("llms.txt")).toContain("](./shatter.html)");
  expect(deployed("docs/index.html")).toContain('href="../shatter.html"');
  expect(deployed("docs/index.html")).toContain('href="../release.html"');
  for (const file of ["release.js", "release.css", "hosts.css"]) {
    expect(deployed("release.html")).toContain("./" + file + "?v=709f8b8c7c0f");
    expect(deployed(file)).not.toHaveLength(0);
  }
  expect(deployed("motion-player.js")).toContain("./shatter.html");
  for (const file of ["shatter.js", "shatter.css"]) {
    expect(deployed("shatter.html")).toContain("./" + file + "?v=709f8b8c7c0f");
    expect(deployed(file)).not.toHaveLength(0);
  }
  for (const file of ["motion-player.js", "motion-style.css", "transport.js", "examples.json"]) {
    expect(deployed("motion.html")).toContain(file + "?v=709f8b8c7c0f");
    expect(deployed(file)).not.toHaveLength(0);
  }
  expect(deployed("guide.js")).toContain("console.js?v=709f8b8c7c0f");
  expect(deployed("qwen.js")).toContain("web-llm.js?v=709f8b8c7c0f");
  const printed = await probed(`
    const { guide } = await import(${JSON.stringify(path.join(out, "transport.js"))});
    console.log(JSON.stringify(guide.landscape));
    process.exit(0);
  `);
  expect(JSON.parse(printed.trim().split("\n").pop()!)).toBe("landscape/");
  for (const bad of ["/landscape", "./landscape", "../landscape", 'x" onclick="y'])
    expect(() => buildSite([out], { LANDSCAPE_DIR: bad })).toThrow(/LANDSCAPE_DIR must be folders/);
});

test("the bundled Qwen worker uses registered model IDs and streams tools and HTML with a fake engine", async () => {
  const out = testDir("ccb-qwen-");
  buildSite([out]);
  expect(qwenModels[0].name).toBe("Qwen3.5 9B");
  expect(qwenModels.map((model) => model.size)).toEqual(expect.arrayContaining(["4B", "2B", "0.8B"]));
  // [LAW:effects-at-boundaries] Use the real model catalog as data. The
  // worker in this build can only import the fake engine below.
  const runtime = path.join(out, "web-llm.js");
  fs.renameSync(runtime, path.join(out, "registry.js"));
  fs.writeFileSync(runtime, `
    export { prebuiltAppConfig } from "./registry.js";
    export function CreateMLCEngine(model) {
      async function* create({ extra_body, response_format }) {
        if (extra_body?.enable_thinking !== false) throw new Error("Thinking must be disabled");
        const parts = response_format?.type === "grammar"
          ? ["<think>\\n\\n</think>\\n\\nEDIT"]
          : ["<p>", model + "</p>"];
        for (const content of parts) yield { choices: [{ delta: { content } }] };
        yield { choices: [], usage: { prompt_tokens: 7, completion_tokens: parts.length } };
      }
      return { chat: { completions: { create } } };
    }
  `);
  await probed(`
    import assert from "node:assert/strict";
    import { prebuiltAppConfig } from ${JSON.stringify(runtime)};
    globalThis.onmessage = null;
    const send = data => new Promise((resolve, reject) => {
      const chunks = [];
      globalThis.postMessage = ({ type, text, message, content }) => {
        if (type === "error") reject(new Error(message));
        if (type === "chunk") chunks.push(text);
        if (type === "ready") resolve();
        if (type === "done") resolve({ chunks, content });
      };
      onmessage({ data });
    });
    for (const { id: model, name } of ${JSON.stringify(qwenModels)}) {
      assert.ok(prebuiltAppConfig.model_list.some(entry => entry.model_id === model), model);
      assert.ok(model.startsWith(name.replace(" ", "-") + "-"), name + " loaded " + model);
      await import(${JSON.stringify(path.join(out, "qwen.js"))} + "?" + model);
      await send({ type: "load", model });
      const request = { model, system: "", user: "", max: 64 };
      const tool = await send({ ...request, grammar: 'root ::= "EDIT"' });
      assert.deepEqual(tool, { chunks: ["EDIT"], content: "EDIT" });
      const edit = await send({ ...request, document: true });
      const html = "<p>" + model + "</p>";
      assert.deepEqual(edit, { chunks: ["<p>", html], content: html });
    }
  `);
});

// [LAW:verifiable-goals] The Pages site (site/) promises a bar that renders and
// clicks with no server: the built transport.js runs the daemon's own request
// handler over a simulated machine. This test builds the site and runs the
// built bundle in a bare Node process, the bundle alone, nothing from src:
// a render draws the bar of the simulated repository, a click on the door is
// the daemon's click and opens the menu, and the scenario moves the bar without
// taking the session from the visitor (the menu they opened stays open). A
// copy the page cannot make says so, with its text, and menus run in the
// page: the daemon it asks about is the page's own.
test("the built site renders, clicks, and seeks its scenario with no server", async () => {
  // Built into a directory of its own, so a test run never replaces the developer's site/dist.
  const out = testDir("ccb-site-");
  buildSite([out]);
  const probe = `
    const { guide } = await import(${JSON.stringify(path.join(out, "transport.js"))});
    if (guide.landscape !== null) throw new Error("a build outside the deploy links to an explorer: " + guide.landscape);
    // The scenario plays on the wall clock, so a moment the probe reads would
    // last only as long as the machine lets it. Held, it moves only when the
    // probe seeks it.
    guide.scenario.pause();
    const size = { width: 120, rows: 40 };
    // The page's first render compiles the config in its arrival turn, which
    // can spend its whole deadline, so what has not answered draws pending;
    // the page's next redraw waits for it, as Claude Code's next tick does.
    // A fact the daemon reads on its own clock (the branch, a seeked
    // transcript) reaches the page on the redraw after it lands, as it reaches
    // Claude Code on a later tick. So a draw waits on the fact it expects, never
    // on a count of redraws, which only a fast machine keeps, and for as long as
    // the probe is let run: the timeout that ends it is the one bound. Its pipes
    // close with the kill, so the wait is named before it starts.
    const text = display => display.lines.flat().flatMap(cell => cell.runs.map(run => run.text)).join("");
    const redrawUntil = async (want) => {
      console.error("waiting for a frame showing " + JSON.stringify(want));
      let frame = await guide.render(size);
      while (!text(frame).includes(want))
        frame = await new Promise((r) => setTimeout(r, 50)).then(() => guide.render(size));
      return frame;
    };
    const cold = await guide.render(size);
    const first = await redrawUntil("fix-cache-timer");
    const door = first.lines.flat().find(c => c.link?.label === "🍫").link;
    const refused = await guide.activate(door.url);
    const opened = await guide.render(size);
    const copy = opened.lines.flat().find(c => c.link?.description.startsWith("copy ")).link;
    const copied = await guide.activate(copy.url); // bare Node has no clipboard
    guide.scenario.seekSeconds(27);
    // A seek rewrites the transcript, and the daemon reads it when its watch
    // hears the write, not when a request arrives.
    const working = await redrawUntil("Finding the race");
    console.log(JSON.stringify({cold:text(cold), first:text(first), opened:text(opened), working:text(working),
       ansi:first.ansi(), refused, copied}));
    process.exit(0);
  `;
  const printed = await probed(probe);
  const r = JSON.parse(printed.trim().split("\n").pop()!);
  expect(r.ansi).toContain("fix-cache-timer");
  expect(r.cold).toContain("~/c/tidepool");
  expect(r.first).toContain("~/c/tidepool");
  expect(r.first).toContain("fix-cache-timer");
  expect(r.refused).toBeNull();
  expect(r.opened).toContain("🎨 look");
  // Turn 1, mid-work: the todo list and the tools the transcript says are running.
  expect(r.working).toMatch(/2\/3 Finding the race/);
  expect(r.working).toContain("Bash");
  // The seek moved the scenario, not the session: the menu the click opened is still open.
  expect(r.working).toContain("🎨 look");
  expect(r.copied).toMatch(/^the browser did not copy .*; the text: \S+$/);
});

// [LAW:verifiable-goals] `pnpm site:dev` promises the page as it is on disk, served to this machine
// alone, that reloads itself when the build changes; a plain build promises none of that.
describe("the dev server", () => {
  const RELOADS = 'new EventSource("/esbuild")';

  // What a test makes is removed when it ends, passed or not; the server dies before its directory goes.
  const cleanups: Array<() => void> = [];
  afterEach(() => {
    while (cleanups.length > 0) cleanups.pop()!();
  });
  const tmpDir = () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ccb-site-"));
    cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
    return dir;
  };

  test("serves the page from disk on loopback, and only the served bundle reloads the page", async () => {
    const server = spawn("node", [path.join(ROOT, "site/build.mjs"), "--serve", "--port", "0", tmpDir()], { env: withoutLandscape() });
    cleanups.push(() => server.kill());
    const serving = await new Promise<string>((resolve, reject) => {
      let said = "";
      server.stdout.on("data", (chunk) => {
        said += chunk;
        const line = said.split("\n").slice(0, -1).find((l) => l.startsWith("serving "));
        if (line !== undefined) resolve(line);
      });
      server.stderr.on("data", (chunk) => (said += chunk));
      server.on("exit", () => reject(new Error(`the dev server exited before serving: ${said}`)));
    });
    // It prints the addresses esbuild bound: loopback, and nothing else.
    expect(serving).toMatch(/^serving http:\/\/127\.0\.0\.1:\d+\/$/);
    const url = serving.slice("serving ".length);
    const home = await (await fetch(url + "index.html")).text();
    expect(home).toContain('href="./docs/segment-authoring.html"');
    expect(await (await fetch(url + "transport.js")).text()).toContain(RELOADS);
    expect(await (await fetch(url + "live.html")).text()).toContain('url=./?inspect#demo');

    const built = tmpDir();
    buildSite([built]);
    expect(fs.readFileSync(path.join(built, "transport.js"), "utf8")).not.toContain(RELOADS);
    expect(fs.readFileSync(path.join(built, "index.html"), "utf8")).toBe(home);
    expect(fs.readFileSync(path.join(built, "live.html"), "utf8")).toContain('url=./?inspect#demo');
    const links = fs.readFileSync(path.join(built, "llms.txt"), "utf8").matchAll(/\]\(\.\/([^)]*)\)/g);
    const documents = Array.from(links, match => match[1]!.split("#")[0]!);
    expect(documents).toContain("schema/cc-candybar.schema.json");
    for (const asset of ["guide.js", "console.js", "xterm.css", "qwen.js", "web-llm.js", "style.css", "candy.svg", "FFLATE-LICENSE", "SPACE-GROTESK-LICENSE", ...documents])
      expect(fs.statSync(path.join(built, asset)).size).toBeGreaterThan(0);
  });

  test("the downloaded connector follows only the selected file, including partial writes and replacement", async () => {
    const dir = tmpDir();
    const built = tmpDir();
    buildSite([built]);
    const cli = "candybar-connect.cjs";
    fs.copyFileSync(path.join(built, cli), path.join(dir, cli));
    const sessions = path.join(dir, "projects", "sample");
    fs.mkdirSync(sessions, { recursive: true });
    const file = path.join(sessions, "chosen.jsonl");
    const line = (type: string, content: unknown) => JSON.stringify({
      type, timestamp: "2026-02-01T12:00:00Z", message: { content },
    }) + "\n";
    const start = line("assistant", [{ type: "tool_use", name: "Read", id: "a", input: { file_path: "private" } }]);
    fs.writeFileSync(file, line("user", "private prompt") + start.slice(0, -3));
    fs.writeFileSync(path.join(sessions, "other.jsonl"), start);
    const server = spawn(process.execPath, [cli, "chosen"], {
      cwd: dir, env: { ...process.env, CLAUDE_CONFIG_DIR: dir },
    });
    cleanups.push(() => server.kill());
    const origin = await new Promise<string>((resolve, reject) => {
      let output = "";
      server.stdout.on("data", data => {
        output += data;
        const match = output.match(/Open (http:\/\/127\.0\.0\.1:\d+)\//);
        if (match) resolve(match[1]!);
      });
      server.stderr.on("data", data => reject(new Error(String(data))));
      server.on("exit", code => reject(new Error("connector exited " + code)));
    });
    const index = await fetch(origin);
    expect(index.headers.get("x-candybar-connector")).toBe("1");
    expect(await index.text()).toContain("guide.js");
    expect((await fetch(origin + "/projects/sample/chosen.jsonl")).status).toBe(404);
    const address = origin.replace("http:", "ws:") + "/activity";
    const refused = new WebSocket(address, { origin: "https://outside.invalid" });
    await expect(once(refused, "open")).rejects.toThrow("403");
    const connect = () => {
      const peer = new WebSocket(address, { origin });
      cleanups.push(() => peer.terminate());
      return peer;
    };
    const peer = connect();
    async function next(client: WebSocket) {
      const [bytes] = await once(client, "message", { signal: AbortSignal.timeout(5000) });
      expect(String(bytes)).not.toContain("private");
      return JSON.parse(String(bytes));
    }
    expect(await next(peer)).toMatchObject({ reset: true, events: [{ kind: "prompt" }] });
    fs.appendFileSync(file, start.slice(-3) + line("user", [{type: "tool_result", tool_use_id: "a", content: "private output"}]));
    expect(await next(peer)).toMatchObject({ reset: false, events: [
      { kind: "response", calls: [{name: "Read", id: "a"}] }, { kind: "result", ids: ["a"] },
    ] });
    fs.writeFileSync(file + ".new", start.replace("Read", "Edit"));
    fs.renameSync(file + ".new", file);
    const after = await next(peer);
    expect(after).toMatchObject({ reset: true, events: [{ calls: [{ name: "Edit" }] }] });
    peer.close();
    expect(await next(connect())).toEqual(after);
  });

  // [LAW:behavior-not-structure] Run the exported programs from another
  // directory, the way a project's test command and a release hook use them.
  test("the test wrapper publishes the exit code beside the plugin and returns it to the caller", () => {
    const kit = tmpDir();
    const cwd = tmpDir();
    const run = path.join(kit, "run.mjs");
    fs.copyFileSync(path.join(ROOT, "examples/plugins/checks/run.mjs"), run);
    const child = spawnSync(process.execPath, [run, process.execPath, "-e", "process.exit(17)"], {cwd});
    expect(child.status).toBe(17);
    expect(JSON.parse(fs.readFileSync(path.join(kit, "checks.json"), "utf8"))).toMatchObject({
      project: path.basename(cwd), state: "failed", code: 17,
    });
    const stopped = spawnSync(process.execPath, [run, process.execPath, "-e","process.kill(process.pid, 'SIGTERM')"], {cwd});
    expect(stopped.signal).toBe("SIGTERM");
    expect(JSON.parse(fs.readFileSync(path.join(kit,"checks.json"),"utf8"))).toMatchObject({
      state:"stopped",signal:"SIGTERM",
    });
    const missing = spawnSync(process.execPath, [run,path.join(kit,"no-such-command")], {cwd});
    expect(missing.status).not.toBe(0);
    expect(JSON.parse(fs.readFileSync(path.join(kit,"checks.json"),"utf8"))).toMatchObject({
      state:"error",reason:"ENOENT",
    });
  });

  test("the release probe reports the server's actual revision and surfaces HTTP failure", async () => {
    const kit = tmpDir();
    const probe = path.join(kit, "probe.mjs");
    fs.copyFileSync(path.join(ROOT, "examples/plugins/health/probe.mjs"), probe);
    const endpoint = createServer((req,res)=>{
      res.writeHead(req.url === "/ready" ? 200 : 503, { "X-Release-ID": "a1b2c3" });
      res.end();
    });
    await new Promise<void>((resolve,reject)=>{
      endpoint.once("error", reject);
      endpoint.listen(0,"127.0.0.1",resolve);
    });
    try {
      const address = endpoint.address();
      if (!address || typeof address === "string") throw new Error("Missing HTTP port");
      const run = (route: string)=>promisify(execFile)(process.execPath, [
        probe, "staging", "http://127.0.0.1:" + address.port + route,
      ]);
      const result = ()=>JSON.parse(fs.readFileSync(path.join(kit,"health.json"),"utf8"));
      await run("/ready");
      expect(result()).toMatchObject({env:"staging", status:200, release:"a1b2c3", ms:expect.any(Number)});
      await expect(run("/unavailable")).rejects.toMatchObject({code:1});
      expect(result()).toMatchObject({env:"staging", status:503, release:"a1b2c3"});
      for (const invalid of ["not a URL", ""]) {
        await run("/ready");
        await expect(promisify(execFile)(process.execPath, [probe, "production", invalid]))
          .rejects.toMatchObject({code:1});
        expect(result()).toMatchObject({env:"production", status:0, release:""});
      }
    } finally {
      endpoint.close();
    }
  });

  test("refuses a flag it does not know, a port that is not one, and a port with nothing to serve, and builds nothing", () => {
    const out = path.join(os.tmpdir(), `ccb-site-refused-${process.pid}`);
    const refused: Array<[string[], RegExp]> = [
      [["--serve", "--bogus"], /--bogus/],
      [["--serve", "--port", "http"], /--port must be a port number/],
      [["--serve", "--port", ""], /--port must be a port number/],
      [["--serve", "--port", "65536"], /--port must be a port number/],
      [["--port", "9000"], /use it with --serve/],
      [["extra"], /one output directory at most/],
    ];
    for (const [args, said] of refused) expect(() => buildSite([...args, out])).toThrow(said);
    expect(fs.existsSync(out)).toBe(false);
  });
});

// [LAW:verifiable-goals] Exercise the delivered file and its real PTY in an
// empty directory. The only stand-ins are the installed Claude and the desktop.
test("the downloaded demo opens a fresh interactive Claude terminal and follows its activity", async () => {
  const built = testDir("ccb-terminal-build-");
  const project = fs.realpathSync(testDir("ccb-claude-terminal-"));
  buildSite([built]);
  const cli = path.join(project, "candybar-connect.cjs");
  fs.copyFileSync(path.join(built, "candybar-connect.cjs"), cli);
  const bin = path.join(project, "bin");
  const config = path.join(project, "claude-config");
  const old = path.join(config, "projects", "another-project");
  fs.mkdirSync(bin);
  fs.mkdirSync(old, { recursive: true });
  fs.writeFileSync(path.join(old, "old.jsonl"), JSON.stringify({
    type: "assistant", timestamp: new Date().toISOString(),
    message: { content: [{ type: "tool_use", id: "wrong", name: "Edit" }] },
  }) + "\n");
  const script = (file: string, code: string) =>
    fs.writeFileSync(path.join(bin, file), "#!/usr/bin/env node\n" + code, { mode: 0o700 });
  script("claude", fs.readFileSync(path.join(ROOT, "test/fixtures/claude-terminal.cjs"), "utf8"));
  script(process.platform === "darwin" ? "open" : "xdg-open", `
    const fs = require('node:fs');
    fs.writeFileSync('opening', process.argv[2]);
    fs.renameSync('opening', 'opened');
  `);

  const changes = testChanges();
  const server = spawn(process.execPath, [cli], { cwd: project, env: {
    ...process.env, CLAUDE_CONFIG_DIR: config, CLAUDECODE: "1", CLAUDE_CODE_CHILD_SESSION: "1",
    CC_CANDYBAR_LAUNCH_ID: "other-launch", COLUMNS: "10", LINES: "10",
    PATH: [bin, path.dirname(process.execPath), process.env.PATH].join(path.delimiter),
  } });
  const exited = once(server, "exit");
  atTestEnd("the Claude launcher", () => { server.kill(); });
  let spoken = "";
  for (const stream of [server.stdout, server.stderr]) {
    stream.on("data", chunk => { spoken += chunk; changes.notify(); });
  }
  quotedInFailure("the Claude launcher output", { mark: () => 0, since: () => [spoken] });
  const opened = path.join(project, "opened");
  await eventually(() => fs.existsSync(opened), "the launcher to hand its URL to the browser");
  const url = new URL(fs.readFileSync(opened, "utf8"));
  expect(url.hostname + url.search + url.hash).toBe("127.0.0.1?recipe=claude#demo");
  expect((await fetch(url)).headers.get("x-candybar-connector")).toBe("terminal");
  const endpoint = url.origin.replace("http:", "ws:") + "/terminal";
  const refused = new WebSocket(endpoint, { origin: "https://outside.invalid" });
  await expect(once(refused, "open")).rejects.toThrow("403");

  const peer = new WebSocket(endpoint, { origin: url.origin });
  atTestEnd("the browser terminal socket", () => peer.terminate());
  let terminal = "";
  const packets: TerminalPacket[] = [];
  peer.on("message", (raw) => {
    const packet = JSON.parse(String(raw)) as TerminalPacket;
    packets.push(packet);
    if (packet.type === "output") terminal += packet.text;
    changes.notify();
  });
  quotedInFailure("the browser terminal output", { mark: () => 0, since: () => [terminal] });
  await testAnswer(once(peer, "open"), "the browser terminal socket to open");
  peer.send(JSON.stringify({ type: "resize", cols: 93, rows: 29 }));
  await changes.waitFor(() => terminal.includes("Type a prompt"), "Claude to accept input before the transcript exists");
  expect(terminal).toContain(`in ${project}`);
  expect(terminal).toContain("Terminal size 93x29");
  expect(packets.map(packet => packet.type)).not.toContain("events");

  peer.send(JSON.stringify({ type: "resize", cols: 101, rows: 33 }));
  peer.send(JSON.stringify({ type: "input", text: "\t\x1b\x03hello from xterm\r" }));
  await changes.waitFor(() => terminal.includes("Terminal size 101x33"), "Claude to see the browser resize");
  await changes.waitFor(() => terminal.includes("Claude received hello from xterm"), "Claude to receive browser input");
  await changes.waitFor(() => packets.some(packet => packet.type === "events"), "Candybar to receive activity from the new transcript");
  for (const key of [9, 27, 3]) expect(terminal).toContain("Key " + key);
  expect(packets.find(packet => packet.type === "events")).toMatchObject({
    reset: true, events: [
      { kind: "prompt" },
      { kind: "response", calls: [{ id: "read", name: "Read" }] },
      { kind: "result", ids: ["read"] },
    ],
  });

  const transcripts = path.join(config, "projects", "fixture-project");
  const transcript = path.join(transcripts, fs.readdirSync(transcripts)[0]!);
  const beforeLoss = packets.length;
  fs.renameSync(transcript, transcript + ".away");
  await changes.waitFor(() => packets.slice(beforeLoss).some(packet => packet.type === "error"),
    "the bar to report an unavailable transcript");
  const beforeRestore = packets.length;
  fs.renameSync(transcript + ".away", transcript);
  await changes.waitFor(() => packets.slice(beforeRestore).some(packet => packet.type === "events" && packet.reset),
    "the bar to restore the activity feed on the same terminal socket");

  const beforeClear = packets.length;
  peer.send(JSON.stringify({ type: "input", text: "/clear\r" }));
  await changes.waitFor(() => packets.slice(beforeClear).some(packet =>
    packet.type === "events" && packet.reset && packet.events.length === 0,
  ), "the bar to release the cleared conversation while Claude waits for input");
  peer.send(JSON.stringify({ type: "input", text: "work in the next conversation\r" }));
  await changes.waitFor(() => packets.slice(beforeClear).some(packet =>
    packet.type === "events" && packet.events.some(event =>
      event.kind === "response" && event.calls.some(call => call.name === "Glob"),
    ),
  ), "the bar to read the successor conversation reported by the same Claude process");

  peer.close();
  await eventually(() => fs.existsSync(path.join(project, "claude-stopped")), "the tab close to hang up Claude");
  server.kill("SIGHUP");
  await expect(testAnswer(exited, "the launcher to stop after a hangup")).resolves.toEqual([129, null]);
});
