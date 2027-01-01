import { DOOR_CLOSE_GLYPH } from "../../src/config/glyph-library";
import { execFile, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import { createServer } from "node:http";
import { promisify } from "node:util";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import { WebSocket } from "ws";
import { defaultQwen, qwenModels } from "../../site/activity";
import { testDir } from "../helpers/test-end";
import { ROOT, buildSite, probed, withoutLandscape } from "../helpers/pages-site";

jest.setTimeout(60_000);

test("the deploy's LANDSCAPE_DIR is the live bar's link to the explorer, and a path outside the page is refused", async () => {
  const out = testDir("ccb-site-");
  buildSite([out], { LANDSCAPE_DIR: "landscape", GITHUB_SHA: "709f8b8c7c0f0000" });
  const deployed = (file: string) => fs.readFileSync(path.join(out, file), "utf8");
  for (const file of ["style.css", "xterm.css", "guide.js", "transport.js"])
    expect(deployed("index.html")).toContain(file + "?v=709f8b8c7c0f");
  expect(deployed("index.html")).toContain('href="./motion.html"');
  expect(deployed("index.html")).toContain('href="./studies.html"');
  expect(deployed("docs/index.html")).toContain('href="../studies.html"');
  expect(deployed("motion-player.js")).toContain("./studies.html");
  expect(deployed("llms.txt")).toContain("](./studies.html)");
  // The portable build precedes the experiment builders, even in CI.
  const catalogue = deployed("studies.html");
  expect(catalogue).not.toContain("cc-candybar:page");
  expect(catalogue).toContain('href="./motion.html#scene=fracture"');
  expect(catalogue).toContain('href="./shatter.html"');
  expect(catalogue).toContain('href="./release.html"');
  for (const study of [
    "studies/lantern/press.html",
    "studies/glasswing/index.html",
    "studies/interactions/view/live.html",
    "studies/examples/index.html",
    "photon-wheel.html",
    "split-star.html",
    "landscape/index.html",
  ])
    expect(catalogue).toContain(
      `href="https://promptctl.github.io/cc-candybar/main/${study}"`,
    );
  for (const retiredLink of [
    "studies/examples/index.html?study",
    "studies/examples/comets.html",
    "studies/interactions/view/index.html",
    "studies/lantern/pickup.html",
  ])
    expect(catalogue).not.toContain(
      `href="https://promptctl.github.io/cc-candybar/main/${retiredLink}"`,
    );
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
  expect(deployed("motion-player.js")).toContain("./release.html");
  for (const file of ["shatter.js", "shatter.css"]) {
    expect(deployed("shatter.html")).toContain("./" + file + "?v=709f8b8c7c0f");
    expect(deployed(file)).not.toHaveLength(0);
  }
  for (const file of ["motion-player.js", "motion-style.css"]) {
    expect(deployed("motion.html")).toContain(file + "?v=709f8b8c7c0f");
    expect(deployed(file)).not.toHaveLength(0);
  }
  expect(deployed("motion.html")).not.toContain("transport.js");
  expect(deployed("motion.html")).not.toContain("examples.json");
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

test("the study client loads beside the page for both a directory query and a file link", async () => {
  const out = testDir("ccb-study-app-");
  const source = path.join(out, "lamps.ts");
  fs.writeFileSync(source, 'document.title = "Night shift"');
  await probed(`
    import { buildStudyClients } from "./site/study-clients.mjs";
    const entryPoint = ${JSON.stringify(source)};
    await buildStudyClients(${JSON.stringify(out)}, [
      {entryPoint, href:"studies/night-shift/?sources"},
      {entryPoint, href:"studies/glasswing/nearest.html"},
    ]);
  `);
  for (const folder of ["night-shift", "glasswing"])
    expect(fs.readFileSync(path.join(out, "studies", folder, "app", "lamps.js"), "utf8")).toContain("Night shift");
  expect(fs.existsSync(path.join(out, "studies", "app"))).toBe(false);
});

test("the public catalogue refuses unlisted browser pages, missing links and empty replay data", async () => {
  await probed(`
    import assert from "node:assert/strict";
    import { checkStudies } from "./site/studies.mjs";
    import { pageStamp, versionAssets } from "./site/asset-version.mjs";
    const imports = '<script src="../../other.js?locale=en#chart"></script><script>import("./local.js?v=before")</script>';
    assert.equal(versionAssets(imports, "updated"),
      '<script src="../../other.js?locale=en&v=updated#chart"></script><script>import("./local.js?v=updated")</script>');
    const remote = '<script src="https://example.com/remote.js"></script>';
    assert.equal(versionAssets(remote, "updated"), remote);
    const entries = [{source:"site/index.html", href:"?inspect#demo"}];
    const contents = name => name === "studies.html" ? '<a href="./?inspect#demo">Open</a>' : "built";
    const tracked = ["site/index.html", "site/layout.html"];
    const preview = [{source:"site/index.html", href:"studies/index.html"}];
    const page = (name, html) => pageStamp(name, "updated") + html;
    const live = name => name === "studies.html"
      ? page(name, '<a href="./studies/index.html">View</a>')
      : name === "studies/index.html"
        ? page(name, '<script src="./live.js?v=updated"></script><script>const label="xterm.js"</script>')
        : "built";
    checkStudies(preview, tracked, live, "updated");
    assert.throws(() => checkStudies(preview, tracked, live, "old"), /Missing production/);
    assert.throws(() => checkStudies(preview, tracked,
      name => live(name).replace("v=updated", "v=old"), "updated"), /Outdated/);
    assert.throws(() => checkStudies(preview, tracked, name => name === "studies/live.js" ? "" : live(name), "updated"), /Empty study asset/);
    const nested = [{source:"site/index.html", href:"studies/night-shift/?sources"}];
    const read = name => {
      if (name === "studies.html") return page(name, '<a href="./studies/night-shift/?sources">Lights</a>');
      if (name === "studies/night-shift/index.html") return page(name, '<script src="./lamps.js?v=updated"></script>');
      if (name === "studies/night-shift/") throw Error("read a directory");
      return "built";
    };
    checkStudies(nested, tracked, read, "updated");
    assert.throws(() => checkStudies(nested, tracked, name =>
      name === "studies/night-shift/index.html" ? page("index.html", "wrong page") : read(name),
    "updated"), /Missing production/);
    for (const absent of ["studies/night-shift/index.html", "studies/night-shift/lamps.js"])
      assert.throws(() => checkStudies(nested, tracked, name => name === absent ? "" : read(name), "updated"), /Empty study asset/);
    checkStudies(entries, tracked, contents);
    assert.throws(() => checkStudies(entries, [...tracked, "packages/motion-v2/example/new.html"], contents), /Unlisted browser page/);
    assert.throws(() => checkStudies(entries, tracked, () => "built"), /Missing study link/);
    for (const file of [
      "index.html", "studies/interactions/evidence/rigid-controls.json", "studies/interactions/evidence/display.json",
      "studies/examples/app/rapier-screen.js", "studies/examples/app/rapier-print.js", "studies/examples/app/rapier-windows.js",
    ])
      assert.throws(() => checkStudies(entries, tracked, name => name === file ? "" : contents(name)), /Empty study asset/);
  `);
});

test("the bundled Qwen worker uses registered model IDs and streams role-based conversations with a fake engine", async () => {
  const out = testDir("ccb-qwen-");
  buildSite([out]);
  expect(defaultQwen.name).toBe("Qwen3.5 4B");
  expect(qwenModels.map((model) => model.size)).toEqual(expect.arrayContaining(["9B", "4B", "2B", "0.8B"]));
  // [LAW:effects-at-boundaries] Use the real model catalog as data. The
  // worker in this build can only import the fake engine below.
  const runtime = path.join(out, "web-llm.js");
  fs.renameSync(runtime, path.join(out, "registry.js"));
  fs.writeFileSync(runtime, `
    import assert from "node:assert/strict";
    import { MLCEngine, prebuiltAppConfig } from "./registry.js";
    export { prebuiltAppConfig };
    export async function CreateMLCEngine(model, engineOptions, options) {
      // WebLLM requests its own device, as the real engine does.
      await new GPUAdapter().requestDevice();
      let synced = 0;
      const attached = new Set();
      const pipeline = {
        prefillChunkSize: 1024,
        device: { async sync() { synced++; } },
        tvm: { detachFromCurrentScope(v) { attached.delete(v); return v; } },
        async forwardPrefill() {
          const out = await this.embedAndForward([Array.from({ length: 300 }, (_, i) => i)], 300);
          this.tvm.detachFromCurrentScope(out);
          out.dispose();
        },
        async embedAndForward() {
          const logits = { dispose() {} };
          attached.add(logits);
          return logits;
        },
      };
      async function* create({ extra_body, messages, temperature }) {
        if (extra_body?.enable_thinking !== false) throw new Error("Thinking must be disabled");
        await pipeline.forwardPrefill();
        if (synced < 2) throw new Error("Expected paced prefill syncs, got " + synced);
        if (attached.size !== 0) throw new Error("Expected intermediate logits disposed, left " + attached.size);
        synced = 0;
        if (messages.map(m => m.role).join() !== "system,user,assistant,user" ||
            !messages[3].content.includes("<tool_response>") || temperature !== 0.5)
          throw new Error("Wrong conversation: " + JSON.stringify(messages));
        // Exercise the installed WebLLM conversation formatter with no GPU
        // or weights. A sampled stop token never enters the KV cache.
        let conversation = {};
        let resets = 0;
        const chat = {
          getConversationObject: () => conversation,
          setConversation: value => conversation = value,
          resetChat: () => resets++,
          getFinishReason: () => "stop",
        };
        const prefix = "<think>\\n\\n</think>\\n\\n";
        const feed = history => {
          const input = MLCEngine.prototype.preparePrefillInput({ messages: history }, chat, options);
          conversation.appendMessage(input.lastMsgRole, input.inputStr);
          conversation.appendEmptyThinkingReplyHeader("assistant", prefix);
        };
        feed(messages.slice(0, 2));
        const first = conversation.getPromptArray();
        conversation.finishReply(messages[2].content);
        feed(messages);
        assert.equal(resets, 1);
        const warm = [...first, messages[2].content.slice(prefix.length), ...conversation.getPromptArrayLastRound()];
        conversation = {};
        feed(messages);
        const cold = conversation.getPromptArray().join("");
        assert.equal(warm.join(""), cold);
        assert.ok(cold.includes("Checking<|im_end|>\\n<|im_start|>user\\n<tool_response>"));
        assert.ok(cold.includes("Guide $&") && cold.includes("Explain $& and $$"));
        assert.deepEqual(conversation.getStopTokens(), prebuiltAppConfig.model_list.find(m => m.model_id === model).overrides.conv_config.stop_token_ids);
        const parts = [prefix, "Hello ", model];
        for (const content of parts) yield { choices: [{ delta: { content } }] };
        yield { choices: [], usage: { prompt_tokens: 7, completion_tokens: parts.length } };
      }
      return {
        reload: async () => {},
        tokenize: async text => new Int32Array(text.length),
        loadedModelIdToPipeline: new Map([[model, pipeline]]),
        chat: { completions: { create } },
      };
    }
  `);
  await probed(`
    import assert from "node:assert/strict";
    import { prebuiltAppConfig } from ${JSON.stringify(runtime)};
    globalThis.onmessage = null;
    // The page starts the worker only where WebGPU exists.
    let loseDevice;
    globalThis.GPUAdapter = class {
      async requestDevice() {
        return { lost: new Promise(resolve => loseDevice = resolve) };
      }
    };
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
      const messages = [
        {role: "user", content: "Explain $& and $$"},
        {role: "assistant", content: "<think>\\n\\n</think>\\n\\nChecking"},
        {role: "observation", content: "Box office"},
      ];
      const response = await send({ model, system: "Guide $&", messages, max: 64, temperature: 0.5 });
      assert.deepEqual(response.chunks, ["<think>\\n\\n</think>\\n\\n", "Hello ", model]);
      assert.equal(response.content, response.chunks.join(""));
    }
    // A device the engine was granted, lost while Qwen is idle, still reaches
    // the host. WebLLM destroys its own device when an allocation runs out of memory.
    const reported = new Promise(resolve => globalThis.postMessage = resolve);
    loseDevice({ message: "Device was destroyed." });
    const report = await reported;
    assert.equal(report.type, "error");
    assert.ok(report.message.startsWith("Qwen lost its GPU device."), report.message);
    assert.ok(report.message.includes("The browser reported: Device was destroyed."), report.message);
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
  expect(r.opened).toContain(DOOR_CLOSE_GLYPH);
  // Turn 1, mid-work: the todo list and the tools the transcript says are running.
  expect(r.working).toMatch(/2\/3 Finding the race/);
  expect(r.working).toContain("Bash");
  // The seek moved the scenario, not the session: the menu the click opened is still open.
  expect(r.working).toContain(DOOR_CLOSE_GLYPH);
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
    const studies = await (await fetch(origin + "/studies.html")).text();
    expect(studies).toContain("https://promptctl.github.io/cc-candybar/main/studies/interactions/view/live.html");
    expect(studies).toContain('href="./motion.html#scene=thermal"');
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
