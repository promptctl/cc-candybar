// [LAW:verifiable-goals] The Pages site (site/) promises a bar that renders and
// clicks with no server: the built transport.js runs the daemon's own request
// handler over a simulated machine. This test builds the site and runs the
// built bundle in a bare Node process, the bundle alone, nothing from src:
// a render draws the bar of the simulated repository, a click on the door is
// the daemon's click and opens the menu, and the scenario moves the bar without
// taking the session from the visitor (the menu they opened stays open). A
// copy the page cannot make says so, with its text, and menus run in the
// page: the daemon it asks about is the page's own.

import { execFile, execFileSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import { createServer } from "node:http";
import { promisify } from "node:util";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import { WebSocket } from "ws";
import { testDir, untilTestEnds } from "../helpers/test-end";

jest.setTimeout(60_000);

const ROOT = process.cwd();

// The deploy alone says where the explorer sits; a build without it has no explorer to link to.
function withoutLandscape(): NodeJS.ProcessEnv {
  const { LANDSCAPE_DIR: _, ...env } = process.env;
  return env;
}

// [LAW:single-enforcer] A synchronous probe blocks Jest's timeout and can
// expire on its own while the test still has time. The test owns the child.
function probed(probe: string): Promise<string> {
  let progress = "";
  return untilTestEnds(async (signal) => {
    const run = promisify(execFile)(process.execPath, ["--input-type=module", "-e", probe], {
      encoding: "utf8", signal,
    });
    run.child.stderr?.on("data", (chunk) => { progress += chunk; });
    return (await run).stdout;
  }, () => "the guide probe to finish\n" + progress);
}

// site/build.mjs as a command, with the deploy's environment unless a test names its own.
function buildSite(args: string[], env: NodeJS.ProcessEnv = {}): void {
  execFileSync("node", [path.join(ROOT, "site/build.mjs"), ...args], { stdio: "pipe", env: { ...withoutLandscape(), ...env } });
}

test("the deploy's LANDSCAPE_DIR is the live bar's link to the explorer, and a path outside the page is refused", async () => {
  const out = testDir("ccb-site-");
  buildSite([out], { LANDSCAPE_DIR: "landscape", GITHUB_SHA: "709f8b8c7c0f0000" });
  const deployed = (file: string) => fs.readFileSync(path.join(out, file), "utf8");
  for (const file of ["style.css", "xterm.css", "guide.js", "transport.js"])
    expect(deployed("index.html")).toContain(file + "?v=709f8b8c7c0f");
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
    const segment = fs.readFileSync(path.join(built, "docs/segment-authoring.html"), "utf8");
    expect(segment).toContain('href="./interaction-authoring.html"');
    expect(segment).toContain('id="a-segment-another-program-ships-plugins"');
    expect(segment).toContain('href="../?recipe=checks#demo"');
    expect(segment).toContain("Expected error");
    expect(segment).not.toContain("transport.js");
    expect(fs.readFileSync(path.join(built, "live.html"), "utf8")).toContain('url=./?inspect#demo');
    const links = fs.readFileSync(path.join(built, "llms.txt"), "utf8").matchAll(/\]\(\.\/([^)]*)\)/g);
    const documents = Array.from(links, match => match[1]!.split("#")[0]!);
    expect(documents).toContain("schema/cc-candybar.schema.json");
    for (const doc of documents.filter(name => name.endsWith(".md"))) {
      const file = path.join(built, doc);
      const linked = fs.readFileSync(file, "utf8").matchAll(/\]\((\.\.?\/[^)#]*)/g);
      for (const match of linked) expect(fs.statSync(path.resolve(path.dirname(file), match[1]!)).size).toBeGreaterThan(0);
    }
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

// [LAW:behavior-not-structure] Drive the public guide against the actual
// downloads. A page may serve the right JSON5 and still show the previous bar.
async function probeGuide(...scenarios: string[]) {
  const out = testDir("ccb-guide-");
  buildSite([out]);
  const harness = `
      import assert from "node:assert/strict";
      import { unzipSync, strFromU8 } from "fflate";
      import { readFileSync } from "node:fs";
      const { guide } = await import(${JSON.stringify(path.join(out, "transport.js"))});
      const examples = JSON.parse(readFileSync(${JSON.stringify(path.join(out, "examples.json"))}, "utf8"));
      const example = name => readFileSync(${JSON.stringify(path.join(out, "examples") + "/")} + name, "utf8");
      const size = { width: 120, rows: 40 };
      const text = display => display.lines.flat(2).flatMap(c => c.runs.map(r => r.text)).join("");
      const draw = () => guide.render(size);
      const use = (name, time) => {
        assert.deepEqual(guide.apply(example("recipes/" + name + ".json5"), time), []);
      };
      const motion=(display,label)=>display.fragments.flat().find(part=>part.reading?.value.includes(label))?.reading?.motion;
      const until = async value => {
        console.error("waiting for " + value);
        for (let attempt=0;;attempt++) {
          const result = await draw();
          if(attempt===120) throw new Error("Missing " + value + " in " + text(result));
          if (value instanceof RegExp ? value.test(text(result)) : text(result).includes(value)) return result;
          await new Promise(resolve => setTimeout(resolve, 50));
        }
      };
      guide.scenario.pause();
  `;
  // [LAW:no-ambient-temporal-coupling] Independent visits share the built
  // guide but each starts with its own session state.
  for (const scenario of scenarios) await probed(harness + scenario + "\nprocess.exit(0);\n");
}

test("the guide honors reduced motion for each display until its own switch is set", async () => {
  const out = testDir("ccb-guide-motion-");
  buildSite([out]);
  await probed(`
    import assert from "node:assert/strict";
    globalThis.matchMedia = query => ({ matches: query === "(prefers-reduced-motion: reduce)" });
    const { guide } = await import(${JSON.stringify(path.join(out, "transport.js"))});
    guide.scenario.pause();
    for (const [globals, expected] of [
      [{}, "false/false/false"],
      [{ renderer: "juiced" }, "false/false/false"],
      [{ webTransitions: true }, "true/false/true"],
      [{ juicedTransitions: true }, "false/true/false"],
    ]) {
      const config = { globals, segments: { flags: { template:
        "motion={{ .webTransitions.effective }}/{{ .juicedTransitions.effective }}/{{ .transitions.effective }}" } }, root: { h: ["flags"] } };
      assert.deepEqual(guide.apply(JSON.stringify(config), "qwen"), []);
      const display = await guide.render({width:120,rows:40});
      const text = display.lines.flat().flatMap(c => c.runs.map(r => r.text)).join("");
      assert.ok(text.includes("motion=" + expected), text);
      display.commit();
    }
    process.exit(0);
  `);
});

test("a visitor can compare sessions, edit and export the running guide's configuration", () => {
  return probeGuide(`
      const click = async (display, name) => {
        const item = display.lines.flat().find(c => c.link && c.runs.map(r => r.text).join("").trim() === name);
        assert.ok(item, "no " + name + " on " + text(display));
        assert.equal(await guide.activate(item.link.url), null);
        return draw();
      };
      // [LAW:behavior-not-structure] Sample the installed WebKit reader
      // on a fixed wall clock. No other event supplies these intermediate colours.
      const now = Date.now;
      let time = now();
      Date.now=()=>time;
      guide.apply('{globals:{effect:"wheel",webTransitions:false},root:{h:["model"]}}',"qwen");
      const moving=await draw();
      moving.commit();
      const colors=()=>moving.window.sample()?.rows.flatMap(r=>r.runs.map(s=>[s.fg,s.bg]));
      const start=colors();
      assert.ok(start?.length);
      // At the default speed the first 150 ms can round to the same
      // truecolor triplet. Cross several color steps in this one held view.
      time+=1200;
      const later=colors();
      assert.ok(later?.length);
      assert.notDeepEqual(later,start);
      Date.now=now;
      use("session", 27);
      const opened = await click(await until("Finding the race"), "🍫");
      assert.match(text(opened), /🎨 look/);

      use("git", 52);
      const ahead = await until("+1 ?");
      assert.ok(!text(ahead).includes("🎨 look"));
      const detail = await click(ahead, "▸");
      assert.match(text(detail), /9b1e3d5/);
      await click(detail, "◂");
      guide.scenario.seekSeconds(58);
      assert.ok(!text(await until("fix-cache-timer ?")).includes("+1"));

      use("context", 80);
      const warning = await until("save a checkpoint");
      assert.match(text(warning), /12% left/);
      guide.scenario.adjust("context", 79);
      assert.ok(!text(await until("21% left")).includes("save a checkpoint"));
      const warnEarlier = warning.source.replace("default: 20", "default: 30");
      guide.apply(warnEarlier);
      guide.scenario.adjust("context", 75);
      assert.match(text(await until("25% left")), /save a checkpoint/);
      guide.apply(warning.source);
      guide.scenario.seekSeconds(43);
      const compacted = new Intl.NumberFormat().format(13_000);
      await until(compacted);
      for (const broken of ["{bad:", "{root:{h:['missing']}}", "{segments:{x:{template:'{{ if }}'}}}"]) {
        assert.throws(() => guide.apply(broken));
        assert.equal((await draw()).source, warning.source);
      }
      const edit = warning.source.replace("}}% left", "}}% available");
      guide.apply(edit);
      await until("available");
      const exported = strFromU8(new Uint8Array(guide.download().bytes));
      assert.equal(exported, edit);

      use("narrow", 27);
      await until("75% left");
      guide.apply(exported);
      assert.match(text(await draw()), /available/);
  `, `
      const compacted = new Intl.NumberFormat().format(13_000);
      const custom = "// My bar\\n{globals:{palette:'dracula', endcaps:'plain'}, root:{h:['model','context']}}";
      const themed = guide.changeRow(custom, {palette:"gruvbox"});
      const moved = guide.changeRow(themed, {move:"context",anchor:"model",relation:"before"});
      assert.deepEqual(guide.apply(moved, 43), []);
      const bar = await until(compacted);
      assert.deepEqual(guide.describe(bar.source).row, {names:["context", "model"], palette:"gruvbox"});
      assert.ok(bar.source.includes("// My bar") && bar.source.includes("endcaps:'plain'"));
      assert.equal(guide.describe(example("recipes/limits.json5")).row, null);

      assert.equal(guide.describe(moved.replace("endcaps:", "preset:'compact', endcaps:")).row, null);
      assert.equal(guide.describe(moved.replace("root:", "insert:[{seg:'today',after:'model'}],root:")).row, null);

      use("builder", 27);
      const commented = (await draw()).source.replace('"context"', '/* space left */ "context"');
      const withUsage = guide.changeRow(guide.changeRow(commented, {remove:"activity"}), {add:"today",after:"context"});
      assert.ok(withUsage.includes("/* space left */"));
      guide.apply(withUsage);
      const total = text(await until("tokens")).split("☉").pop();
      guide.apply(guide.changeRow(withUsage,{palette:"dracula"}));
      assert.equal(text(await until("tokens")).split("☉").pop(), total, "editing re-billed the same work");

      use("limits", 80);
      await until("91%");
      guide.scenario.adjust("fiveHour", 72);
      assert.match(text(await draw()), /72%/);
  `);
});

test("plugin files update the bar and travel with the applied configuration", () => {
  return probeGuide(`
      for (const [name, files] of Object.entries(examples.plugins)) {
        guide.installPlugin(name, files);
        for (const [filename, text] of Object.entries(files)) assert.equal(text, example("plugins/"+name+"/"+filename));
      }
      assert.deepEqual(guide.apply(example("plugin-deploy.json5")), []);
      await until("staging r42 … rolling");
      guide.setData("deploy",JSON.stringify({env:"production",state:"live"}));
      await until("production ✓ live");
      const recipe = example("plugin-deploy.json5");
      assert.throws(() => guide.apply(recipe.replace("./plugins/deploy", "./missing/deploy")), /missing/);
      assert.equal((await draw()).source, recipe);
      const kit = guide.download();
      assert.equal(kit.filename, "cc-candybar-deploy.zip");
      const files = unzipSync(new Uint8Array(kit.bytes));
      const data = strFromU8(files["plugins/deploy/deploy.json"]);
      const definition = strFromU8(files["plugins/deploy/plugin.json5"]);
      assert.equal(strFromU8(files["config.json5"]), recipe);
      assert.equal(definition, example("plugins/deploy/plugin.json5"));
      assert.deepEqual(JSON.parse(data), {env:"production",state:"live"});
      guide.apply(example("plugin-checks.json5"));
      await until("failed · exit 1");
      guide.setData("checks",JSON.stringify({project:"tidepool",state:"stopped",signal:"SIGINT"}));
      await until("Stopped · SIGINT");
      guide.setData("checks", JSON.stringify({project:"tidepool",state:"passed",code:0,seconds:19}));
      await until("passed in 19s");
      const checked = unzipSync(new Uint8Array(guide.download().bytes));
      assert.equal(strFromU8(checked["plugins/checks/run.mjs"]),example("plugins/checks/run.mjs"));
      guide.apply(example("plugin-health.json5"));
      await until("86 ms");
      guide.setData("health", JSON.stringify({env:"staging",status:0,ms:5000,release:""}));
      assert.doesNotMatch(text(await until("unreachable")), /5000 ms/);

      // [LAW:behavior-not-structure] The environment, server release and HTTP
      // result are independent. A green result alone cannot confirm a rollout.
      const release = example("plugin-rollout.json5");
      guide.apply(release);
      guide.setData("health","{}");
      await until("Probe production next");
      guide.setData("health", JSON.stringify({env:"production",status:200,ms:93}));
      await until("Release unknown");
      guide.setData("deploy",JSON.stringify({env:"production",state:"live",release:"r42"}));
      const probe = (release, status=200) => guide.setData("health",JSON.stringify({env:"production",status,ms:93,release}));
      probe("r41");
      await until("Still serving r41");
      probe("",503);
      await until("HTTP 503");
      probe("");
      await until("Release unknown");
      probe("r42");
      await until("✓ HTTP 200 · 93 ms");
      const bundle = unzipSync(new Uint8Array(guide.download().bytes));
      assert.equal(strFromU8(bundle["plugins/health/probe.mjs"]),example("plugins/health/probe.mjs"));
      assert.equal(JSON.parse(strFromU8(bundle["plugins/health/health.json"])).release,"r42");
      assert.equal(JSON.parse(strFromU8(bundle["plugins/deploy/deploy.json"])).env,"production");
      assert.equal(bundle["plugins/checks/run.mjs"],undefined);
  `);
});

test("Inspect traces plain, wrapped and live readings to portable placements independently of links", () => {
  return probeGuide(`
    for (const [name, files] of Object.entries(examples.plugins)) guide.installPlugin(name,files);
    const readings = frame => [...new Set(frame.fragments.flat().map(part=>part.reading).filter(Boolean))];
    const raw = {segments:{sample:{template:"one identical long value across wrapped lines"}},
      root:{h:[{seg:"sample",id:"left"},{seg:"sample",id:"right"}]}};
    guide.apply(JSON.stringify(raw),0);
    const narrow = await guide.render({...size,width:20});
    const parts = narrow.fragments.flat().filter(part=>part.reading?.name==="sample");
    assert.ok(parts.length>2);
    const visible = readings(narrow).filter(r=>r.name==="sample");
    assert.deepEqual(visible.map(r=>r.id),["left","right"]);
    assert.notEqual(visible[0].key, visible[1].key);
    for(const reading of visible)
      assert.equal(reading.value.trim().replace(/ +/g," "), raw.segments.sample.template);
    const picked = visible[1].explain();
    assert.equal(picked.origin,"config.json5");
    assert.match(picked.code,/identical/);
    guide.apply(picked.config);
    assert.deepEqual(readings(await draw()).filter(r=>r.name==="sample").map(r=>r.id),["right"]);
    guide.apply(examples.recipes.rollout,27);
    const first = readings(await draw());
    assert.match(first.find(r=>r.name==="model").explain().origin,/Built into/);
    const verify=first.find(r=>r.name==="verify");
    assert.deepEqual(Object.keys(verify.explain().files).sort(),["deploy","health"]);
    const status=first.find(r=>r.name==="plugins.deploy.status");
    assert.match(status.explain().origin,/deploy.*plugin.json5/);
    guide.setData("deploy",JSON.stringify({env:"production",state:"live",release:"r105"}));
    const updated=readings(await until("r105")).find(r=>r.key===status.key);
    assert.match(updated.value,/r105/);
    guide.apply(examples.recipes.context);
    assert.ok(!readings(await draw()).some(r=>r.key===status.key));
    guide.apply(examples.recipes.qwen,"qwen");
    const project={state:"running",warnings:1,errors:0,passed:2,failed:2,status:503,probes:1,failures:1,detail:""};
    guide.setData("service",JSON.stringify(project));
    const tests=readings(await until("2 fail")).find(r=>r.name==="plugins.service.tests");
    assert.equal(tests.motion.signal.value,"2/2");
    const row=tests.explain();
    assert.match(row.code,/webSignal/);
    const kit=unzipSync(new Uint8Array(guide.download(["service"]).bytes));
    guide.installPlugin("service", Object.fromEntries(Object.entries(kit)
      .filter(([path])=>path.startsWith("plugins/service/")&&!path.endsWith("/"))
      .map(([path,bytes])=>[path.slice("plugins/service/".length),strFromU8(bytes)])));
    guide.apply(row.config,0);
    guide.setData("service",JSON.stringify({...project,passed:4,failed:0}));
    const copied=await until("4 pass");
    const checked=readings(copied).find(r=>r.key===tests.key);
    assert.equal(checked.motion.signal.value,"4/0");
    assert.match(copied.ansi(),/pass/);
    assert.doesNotMatch(text(copied),/Stop Qwen|Undo index.html/);

    // Only the inspected value changes. A byte-only follower can keep its
    // previous ANSI, but the browser has to publish the new observation.
    guide.apply(JSON.stringify({
      globals:{ renderer:"juiced", juicedTransitions:false },
      plugins:["./plugins/service/plugin.json5"],
      segments:{ check:{ template:'{{ webSignal "tests" (printf "%v" .plugins.service.data.passed) }}Monitor' } },
      root:"check"
    }),"qwen");
    const probe=async count=>{
      const next=new Promise(resolve=>{
        const unlisten=guide.scenario.subscribe(async ()=>{
          const picture=await draw();
          if(motion(picture,"Monitor")?.signal.value===String(count)){
            unlisten();
            picture.commit();
            resolve(picture);
          }
        });
      });
      guide.setData("service",JSON.stringify({...project,passed:count}));
      return await next;
    };
    const two=await probe(2), three=await probe(3);
    assert.equal(two.ansi(),three.ansi());
    assert.ok(!three.window);
    guide.apply(examples.recipes.qwen,"qwen");
    assert.ok((await draw()).window);
    assert.equal(three.current(),false);
  `);
});

test("motion and Inspect use the same committed xterm columns, including the overwritten edge", () => {
  return probeGuide(`
    import xterm from "@xterm/xterm";
    import unicode from "@xterm/addon-unicode-graphemes";
    import { tsImport } from "tsx/esm/api";
    const { hitMap } = await tsImport("./site/ui/grid.ts",import.meta.url);
    const { placementsOf } = await tsImport("./src/render/sections.ts",import.meta.url);
    const pane={clientLeft:0,clientTop:0,scrollLeft:0,scrollTop:0,getBoundingClientRect:()=>({left:0,top:0})};
    const term=new xterm.Terminal({allowProposedApi:true,cols:64,rows:30});
    term.loadAddon(new unicode.UnicodeGraphemesAddon());
    const grid={getBoundingClientRect:()=>({left:0,top:0,width:term.cols,height:term.rows}),closest:()=>pane};
    const commit = async display => {
      await new Promise(done=>term.write("\\x1b[2J\\x1b[H\\x1b[?7l"+display.ansi().slice(0,-1).replaceAll("\\n","\\r\\n")+"\\x1b[?7h",done));
      const map=hitMap(term,grid,display,0);
      return {map,picture:map.measure()};
    };
    const write = async display => {
      const {map,picture}=await commit(display);
      for(const [y,line] of picture.lines.entries()){
        const row=term.buffer.active.getLine(y);
        assert.equal(line.map(g=>g.text).join(""),row.translateToString(false).slice(0,line.map(g=>g.text).join("").length));
        for(const glyph of line){
          const {x,w}=glyph.box;
          assert.equal(row.translateToString(false,x,x+w),glyph.text);
          assert.deepEqual([x,x+w],[glyph.from,glyph.to]);
        }
      }
      return {map,picture};
    };
    for(const endcaps of ["plain","powerline"]){
      guide.apply(JSON.stringify({globals:{endcaps,padding:1,webTransitions:false},segments:{
        badge:{template:"é界"},prose:{template:"a longer line that will wrap here"}},
        root:{h:[{seg:"badge",id:"a"},{seg:"badge",id:"b"},"prose"]}}),"qwen");
      for (const width of [18,64]){
        term.resize(width,30);
        const {window,...display}=await guide.render({width,rows:30});
        const {picture}=await write(display);
        for(const {reading} of display.fragments.flat()) if(reading)
          assert.ok(placementsOf(picture).has(reading.key),reading.key);
      }
    }
    term.resize(8,30);
    const part=Symbol.for("cc-candybar.window.part");
    const { composeBar } = await tsImport("./src/render/frame.ts",import.meta.url);
    const { panelRows } = await tsImport("./src/bar-window/panel-rows.ts",import.meta.url);
    const styled=async (texts)=>{
      const runs=texts.map((text,i)=>({text,fg:i===1?"default":"#663399",
        bg:text===" "?"default":undefined,link:text==="X"?"https://example.org/":undefined,
        [part]:{kind:"body",key:String(i)}}));
      const frame={depth:"truecolor",rows:[{kind:"bar",runs}]};
      const groups=panelRows(frame)[0].runs.map(run=>({runs:[run]}));
      const fragments=groups.map(({runs})=>({runs}));
      const {map,picture}=await commit({lines:[groups],fragments:[fragments],ansi:()=>composeBar(frame)});
      return {picture,links:groups.map(g=>map.boxes.get(g)),targets:fragments.map(g=>map.boxes.get(g))};
    };
    for(const [texts,x] of [
      [["👩‍💻👩‍💻","界","X"],6],
      [["123456界","界","X"],7],
      [["ab","c\uFEFF","X","Z"],3],
    ]){
      const {picture,links,targets}=await styled(texts);
      assert.equal(term.buffer.active.getLine(0).getCell(x).getChars(),"X");
      assert.deepEqual(placementsOf(picture).get("2").boxes,[{x,y:0,w:1,h:1}]);
      for(const boxes of [links,targets]) assert.deepEqual([boxes[2].left,boxes[2].width],[x,1]);
    }
    term.options.theme={foreground:"#1e192a",background:"#fbf9f3"};
    const reset=await styled(["a","│"," "]);
    assert.equal(reset.picture.lines[0][1].ink,"#1e192a");
    assert.equal(reset.picture.lines[0][2].paper,undefined);
    const edge=["1234567","x","x","界"].map((text,index)=>({
      runs:[{text,clickable:true,attrs:[],[part]:{kind:"body",key:String(index)}}]
    }));
    const repeated=await write({lines:[edge],fragments:[edge],ansi:()=>"1234567xx界\\n"});
    assert.deepEqual(edge.map(group=>repeated.map.boxes.get(group)?.width),[7,undefined,1,undefined]);
    assert.equal(repeated.picture.lines[0].at(-1).part.key,"2");
    assert.equal(repeated.picture.lines[0].at(-1).offset,7);
    for(const [texts,ansi,shown] of [
      [["123456","👩‍💻"],"123456👩‍💻","123456👩‍💻"],
      [["12345","👩‍💻","Q"],"12345👩‍💻Q","12345👩‍💻Q"],
      [["👩‍💻","1234界́"],"👩‍💻1234界́","👩‍💻1234界́"],
      [["a\u00adb","X"],"abX","abX"],
      [["\u0301","X"],"\u0301X","\u0301X"],
    ]){
      const groups=texts.map(text=>({runs:[{text,clickable:false,attrs:[],[part]:{kind:"body",key:text}}]}));
      const result=await write({lines:[groups],fragments:[groups],ansi:()=>ansi+"\\n"});
      assert.equal(result.picture.lines[0].map(g=>g.text).join(""),shown);
      assert.equal(placementsOf(result.picture).size,groups.length);
      assert.equal(result.map.boxes.get(groups[1]).left,placementsOf(result.picture).get(texts[1]).boxes[0].x);
    }
    term.dispose();
  `);
});

test("one xterm keeps a multiline draft, caret and live actions through overlapping logs and reflow", () => {
  return probeGuide(`
    import xterm from "@xterm/xterm";
    import unicode from "@xterm/addon-unicode-graphemes";
    import { tsImport } from "tsx/esm/api";
    const { attachShell }=await tsImport("./site/ui/shell.ts",import.meta.url);
    const { hitMap }=await tsImport("./site/ui/grid.ts",import.meta.url);
    guide.installPlugin("service",examples.plugins.service);
    guide.apply(examples.recipes.qwen,"qwen");
    const term=new xterm.Terminal({allowProposedApi:true,cols:80,rows:18});
    term.loadAddon(new unicode.UnicodeGraphemesAddon());
    const pane={clientLeft:1,clientTop:1,scrollLeft:4,scrollTop:6,getBoundingClientRect:()=>({left:10,top:10})};
    const grid={
      getBoundingClientRect:()=>({left:11-pane.scrollLeft,top:11-pane.scrollTop,width:term.cols,height:term.rows}),
      closest:()=>pane
    };
    // Exercise the exported ANSI representation against real xterm cells.
    const drawn=async width=>{
      const {window, ...display}=await guide.render({width,rows:18});
      return {display,width,time:null};
    };
    const wide=await drawn(80),narrow=await drawn(36);
    let cols=80, rows=18, painted, resize, opening;
    const commands=[];
    const shell=attachShell(term,async text=>{commands.push(text)},()=>{},(_,initial)=>{
      opening=initial;
      return {cols,rows};
    },
      width=>{resize=width},(display,first)=>painted?.(display,first));
    const buffer=term.buffer.active;
    const row=y=>buffer.getLine(buffer.baseY+y).translateToString(true).replaceAll("\\u00a0"," ");
    const all=()=>Array.from({length:term.rows},(_,i)=>row(i)).join("\\n");
    const waitForFrame=(test)=>new Promise(resolve=>{
      painted=(display,first)=>{if(test(display,first)) resolve(first)};
    });
    try {
      shell.draw(wide);
      shell.write("Doors open in an hour. Nobody can get tickets.", "heading");
      shell.write("Incident");
      const loaded=waitForFrame(display=>display===wide.display);
      shell.begin();
      const initial=await loaded;
      assert.equal(initial+wide.display.lines.length,term.rows,"the opening bar rests at the bottom");
      assert.equal(buffer.baseY,0,"the opening does not create blank scrollback");
      assert.equal(opening,3,"ticket, incident and prompt");
      const printed=waitForFrame(()=>all().includes("next lin!e"));
      // All of this arrives before xterm completes the first repaint.
      term.input("my draft");
      term.input("\\x1b\\r");
      term.input("next line");
      term.input("\\x1b[D");
      shell.write("WARN  Boot");
      shell.write("Qwen ready");
      term.input("!");
      await printed;
      assert.match(all(),/Incident\\nWARN  Boot\\nQwen ready\\n❯ my draft\\nnext lin!e/);
      assert.equal(buffer.cursorX,9);
      assert.deepEqual(commands,[]);
      const reflowed=waitForFrame(display=>display===narrow.display);
      cols=36;
      shell.draw(narrow);
      const first=await reflowed;
      assert.equal(first+narrow.display.lines.length,term.rows);
      assert.equal(resize,36);
      assert.equal(opening,4,"the opening ticket now occupies two rows");
      assert.equal(row(first-1),"next lin!e");
      assert.equal(row(first-2),"❯ my draft");
      assert.equal(all().split("Boot ·").length,2);
      const targets=hitMap(term,grid,narrow.display,first);
      // [LAW:behavior-not-structure] A scrolled terminal still activates
      // the cell beside the prompt, even after the monitor repaints it.
      assert.equal(targets.style.top,first);
      assert.equal(targets.style.left,0);
      const boot=narrow.display.lines.flat().find(cell=>cell.link?.label.startsWith("Boot"));
      const {left,top,width}=targets.boxes.get(boot);
      assert.equal(buffer.getLine(buffer.baseY+first+top).translateToString(false,left,left+width)
        .replaceAll("\\u00a0"," ").trim(),boot.link.label);
      const done=waitForFrame(()=>all().includes("Response"));
      term.input("\\r");
      shell.write("Response");
      await done;
      assert.deepEqual(commands,["my draft\\nnext lin!e"]);
      const recalled=waitForFrame(()=>all().split("next lin!e").length===3);
      term.input("\\x1b[A");
      await recalled;
      assert.equal(all().split("Boot ·").length,2);
      const taller=waitForFrame(display=>display===narrow.display && term.rows===31);
      rows=31;
      shell.paint();
      const last=await taller;
      assert.equal(last+narrow.display.lines.length,term.rows);
      assert.equal(row(last-1),"next lin!e");
      assert.match(all(),/WARN  Boot\\nQwen ready/);
      // A short floating terminal pushes part of the transcript into
      // scrollback. Restoring the workspace must bring that history back.
      const trace=Array.from({length:22},(_,i)=>"request "+i).join("\\n");
      const logged=waitForFrame(()=>all().includes("request 21"));
      shell.write(trace);
      await logged;
      const resizeRows=async height=>{
        const resized=waitForFrame(display=>display===narrow.display && term.rows===height);
        rows=height;
        shell.paint();
        return await resized;
      };
      const previousBase=buffer.baseY;
      await resizeRows(14);
      assert.ok(buffer.baseY>previousBase);
      const restored=await resizeRows(31);
      assert.equal(buffer.baseY,previousBase,"toggling the preview adds no history");
      assert.ok(all().includes(trace),"older and newer output stay together");
      assert.equal(row(restored-1),"next lin!e");
      const extended=waitForFrame((_,first)=>row(first-1)==="more");
      term.input("\\x1b\\r");term.input("more");await extended;
      const shrunk=waitForFrame((_,first)=>row(first-1)==="next lin!e");
      term.input("\\x15");term.input("\\x1b[A");
      await shrunk;
      assert.ok(all().includes(trace));
      assert.equal(buffer.baseY,previousBase,"draft edits preserve the transcript");
      const web=await guide.render({width:cols,rows});
      const visible=waitForFrame(display=>display===web);
      shell.draw({width:cols,display:web,time:null});
      const reserved=await visible;
      assert.equal(row(reserved-1),"next lin!e");
      assert.ok(all().includes(trace));
      assert.equal(row(reserved),"","xterm reserves the web rows without duplicating them");
      const windowMap=hitMap(term,grid,web,reserved);
      assert.equal(windowMap.boxes,undefined);
      assert.equal(windowMap.measure,undefined);
      const refreshed={...web};
      const update=waitForFrame(display=>display===refreshed);
      shell.draw({width:cols,display:refreshed,time:null});
      assert.equal(await update,reserved);
      assert.equal(buffer.baseY,previousBase);

      // Hold a real ANSI write while the service and menu change. The
      // old grid must not acquire the new frame's actions, even on resize.
      const cursorBeforeSwitch=buffer.cursorX;
      size.width=cols;
      const activate=async label=>{
        const picture=await until(label);
        const action=picture.lines.flat().find(cell=>cell.link?.label.includes(label));
        assert.ok(action, "missing " + label + " in " + text(picture));
        assert.equal(await guide.activate(action.link.url),null);
      };
      await activate("🍫");
      await activate("look");
      await activate("renderer");
      await activate("juiced statusline");
      const stream=await until("≤30 fps");
      assert.ok(!stream.window);
      assert.equal(web.current(),false);
      assert.ok(stream.lines.length>narrow.display.lines.length,"the menu wraps");
      await activate("✖");
      const write=term.write.bind(term);
      let flush;
      term.write=(chunk,callback)=>{flush=()=>write(chunk,callback);term.write=write};
      shell.draw({display:stream,width:cols,time:null});
      assert.ok(flush);
      shell.write("Test run finished");
      const project={state:"running",warnings:0,errors:0,passed:4,failed:0,status:200,probes:2,failures:1,detail:""};
      guide.setData("service",JSON.stringify(project));
      const healed=await until("4 pass");
      assert.ok(healed.fragments.flat().some(part=>part.reading?.name==="plugins.service.tests"));
      shell.draw({display:healed,width:cols,time:null});
      assert.doesNotMatch(all(),/4 pass/);
      const arrived=waitForFrame(display=>display===healed);
      flush();
      const line=await arrived;
      healed.commit();
      assert.match(all(),/Test run finished\\n❯ my draft\\nnext lin!e/);
      assert.match(all(),/Tests · 4 pass · 0 fail/);
      assert.ok(hitMap(term,grid,healed,line).boxes.size);
      assert.equal(buffer.cursorX,cursorBeforeSwitch);
      guide.showing(false);
      assert.equal(healed.current(),false);
      guide.showing(true);
      const resumed=await until("4 pass");
      assert.ok(resumed.current() && !resumed.window);
      await activate("🍫");
      await activate("look");
      await activate("renderer");
      await until(/WebKit window +Draw/);
      await activate("WebKit window");
      const restoredBar=await draw();
      assert.ok(restoredBar.window,text(restoredBar));
      assert.equal(resumed.current(),false);
      stream.commit(); // the previous write cannot reclaim the bar
      assert.ok((await draw()).window);
    } finally {
      shell.close();
    }
  `);
});

test("the exported supervisor keeps controls and startup evidence when its port is taken", () => {
  return probeGuide(`
    import { spawn, execFile } from "node:child_process";
    import { createServer } from "node:net";
    import { once } from "node:events";
    import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
    import { tmpdir } from "node:os";
    import { join } from "node:path";
    import { promisify } from "node:util";
    import { createInterface } from "node:readline";
    guide.installPlugin("service",examples.plugins.service);
    guide.apply(examples.recipes.qwen,"qwen");
    const kit=unzipSync(new Uint8Array(guide.download().bytes));
    const cwd=mkdtempSync(join(tmpdir(),"ccb-afterglow-"));
    const prefix="plugins/service/";
    for (const [path, bytes] of Object.entries(kit))
      if (path.startsWith(prefix)) writeFileSync(join(cwd,path.slice(prefix.length)),bytes);
    const child=spawn(process.execPath,["serve.mjs"],{cwd,stdio:["ignore","pipe","inherit"]});
    const conflict=createServer();
    const control=cmd=>promisify(execFile)(process.execPath,["control.mjs",cmd],{cwd,timeout:4000});
    const read=()=>JSON.parse(readFileSync(join(cwd,"service.json"),"utf8"));
    const log=createInterface({input:child.stdout})[Symbol.asyncIterator]();
    async function waitFor(pattern) {
      for (;;) {
        const {value,done}=await log.next();
        if (done) throw Error("Supervisor exited before "+pattern);
        if (pattern.test(value)) return value;
      }
    }
    try {
      const url=(await waitFor(/^Open http/)).split(" ")[1];
      assert.equal((await fetch(url)).status,200);
      await assert.rejects(promisify(execFile)(process.execPath,["serve.mjs"],{cwd,timeout:4000}),/already running/);
      await control("stop");
      assert.equal(read().state,"stopped");
      conflict.listen(Number(new URL(url).port),"127.0.0.1");
      await once(conflict,"listening");
      await control("start");
      const failed=read();
      assert.equal(failed.state,"failed");
      assert.equal(failed.errors,1);
      assert.equal(failed.probes,0);
      await control("logs");
      assert.match(await waitFor(/^ERROR/),/EADDRINUSE/);
      await new Promise(resolve=>conflict.close(resolve));
      await control("start");
      assert.equal(read().state,"running");
      assert.equal(read().errors,0);
      const probe=await fetch(new URL("/health?check=1",url));
      assert.equal(probe.status,503);
      assert.match(probe.headers.get("content-type"),/^application[/]json/);
      await control("server");
      await waitFor(/^GET .*check=1.*503$/);
    } finally {
      if(conflict.listening) conflict.close();
      if(child.exitCode===null && child.signalCode===null) {
        const closed=once(child,"close");
        child.kill();
        await closed;
      }
      rmSync(cwd,{recursive:true,force:true});
    }
  `);
});

test("a stopped Qwen worker loses the draft, retains reported usage and cannot finish over the next turn", () => {
  return probeGuide(`
    import { tsImport } from "tsx/esm/api";
    const { openSession } = await tsImport("./site/ui/session.ts",import.meta.url);
    const { Engine, modelRequirement } = await tsImport("./site/ui/engine.ts",import.meta.url);
    for (const [name, files] of Object.entries(examples.plugins)) guide.installPlugin(name,files);
    guide.apply(examples.recipes.qwen,"qwen");
    const workers=[];
    const gpu={requestAdapter:async()=>null};
    Object.defineProperty(globalThis,"navigator",{value:{gpu},configurable:true});
    assert.match(await modelRequirement(),/Requires WebGPU/);
    const features=new Set();
    gpu.requestAdapter=async()=>({features});
    assert.match(await modelRequirement(),/shader-f16/);
    features.add("shader-f16");
    const requirement=await modelRequirement();
    assert.equal(requirement,"");
    globalThis.Worker=class {
      constructor(){workers.push(this)}
      postMessage(request){this.request=request}
      terminate(){this.stopped=true}
      send(data){this.onmessage({data})}
      done(content){this.send({type:"done",content,input:43,output:7})}
    };
    let run,stop,view;
    const output=[];
    const session=openSession(guide,examples.plugins.service,v=>view=v,p=>new Engine(p,()=>requirement));
    session.attach((execute,interrupt)=>{
      run=execute;
      stop=interrupt;
      return {columns:36,begin(){},close(){},write(text){output.push(text)}};
    });
    assert.match(output.join("\\n"),/hour\\.\\nNobody/);
    const first=view.source;
    const activate=async label=>{
      const f=await until(label);
      const link=f.lines.flat().find(c=>c.link?.label.includes(label))?.link;
      assert.ok(link,"no control for "+label+" on "+text(f));
      assert.equal(await guide.activate(link.url),null);
    };
    await activate("🍫");
    await activate("look");
    // Deal shares its gate with fades. The default window must spin on
    // first use without requiring a visitor to discover that dependency.
    const look=text(await until("transitions"));
    assert.match(look,/☑ WebKit window transitions/);
    assert.match(look,/☑ juiced statusline transitions/);
    assert.doesNotMatch(look,/(native statusline|tmux pane) (speed|transitions)/);
    await activate("renderer");
    const picker=await until("WebKit window");
    assert.match(text(picker),/local display/);
    assert.doesNotMatch(text(picker),/native statusline|tmux pane|needs an attached/);
    await activate("✖");
    await activate("Context");
    assert.match(output.at(-1),/No usage reported.*4,096/);
    await activate("Idle");
    assert.match(output.at(-1),/No tools/);
    assert.equal(workers.length,0);
    const parts=(await draw()).fragments.flat();
    const model=parts.find(f=>f.reading?.name==="model").reading.explain();
    assert.deepEqual(Object.keys(model.files), guide.describe(model.config).plugins);
    const agentReading=parts.find(f=>f.reading?.name==="plugins.service.agent");
    const exported=agentReading.reading.explain();
    assert.equal(exported.isolated,false);
    assert.match(exported.config,/"activity"/);
    // [LAW:behavior-not-structure] A cancelled launch can try again
    // without replacing the project being monitored.
    const loading=session.load();
    workers[0].send({type:"loading",progress:0.37});
    assert.equal(view.progress,"Loading 37%");
    const loaded=await until("Loading 37%");
    assert.deepEqual(motion(loaded,"Loading").light,{kind:"fill",fraction:.37});
    assert.equal(motion(loaded,"Context").light.fraction,0);
    loaded.commit();
    assert.equal(motion(await draw(),"Loading").light.fraction,.37);
    assert.equal(view.loaded,false);
    await activate("🍫");
    await activate("look");
    await activate("renderer");
    await activate("juiced statusline");
    const pushed=await until("≤30 fps");
    assert.ok(!pushed.window);
    assert.match(text(pushed),/███░░░░░ Loading 37%/);
    assert.match(pushed.ansi(),/Loading 37%/);
    pushed.commit();
    await activate("Stop Qwen");
    await loading;
    assert.ok(workers[0].stopped);
    await until("Interrupted");
    await activate("WebKit window");
    assert.ok((await draw()).window);
    await activate("✖");
    assert.equal(motion(await until("Interrupted"),"Interrupted")?.light,undefined);
    assert.equal(view.loaded,false);
    assert.equal(view.progress,"");
    const resume=session.load();
    assert.equal(workers[1].request.type,"load");
    workers[1].send({type:"ready"});
    await resume;
    assert.equal(view.loaded,true);
    assert.equal(motion(await until("Ready"),"Ready")?.light,undefined);
    assert.equal(view.progress,"");
    assert.equal(view.source,first);
    await activate("Server running");
    const pending=run("Change the page");
    const old=workers[1];
    assert.match(old.request.user,/Routes.*GET .tickets.*Change the page/s);
    old.done("EDIT");
    assert.equal(motion(await until("Editing"),"Editing").light.kind,"flow");
    old.send({type:"chunk",text:"<main>partial"});
    assert.equal(view.draft,"<main>partial");
    await activate("🍫");
    await activate("look");
    await activate("renderer");
    await activate("juiced statusline");
    await until("≤30 fps");
    await activate("✖");
    const active=await until(/[⠀-⣿] Editing/);
    assert.match(text(active),/[⠀-⣿] Editing/);
    const usage=active.current;
    active.commit();
    assert.equal(view.draft,"<main>partial");
    assert.equal(workers.length,2);
    await activate("Editing");
    assert.match(output.at(-1),/Edit index.html.*pending/);
    await activate("Tests ·");
    await activate("Run tests");
    assert.match(output.at(-1),/FAIL  Ticket link/);
    await activate("/health");
    assert.match(output.at(-1),/503 .*degraded/);
    await activate("tokens");
    assert.match(output.at(-1),/43 . 4,096.*50 tokens.*43 input . 7 output/s);
    const zip=unzipSync(new Uint8Array(guide.download().bytes));
    assert.equal(strFromU8(zip["plugins/service/index.html"]),first);
    assert.equal(JSON.parse(strFromU8(zip["plugins/service/service.json"])).agent,undefined);
    await activate("Stop Qwen");
    await assert.rejects(pending,/Interrupted/);
    assert.ok(old.stopped);
    assert.equal(view.draft,undefined);
    assert.equal(view.previous,undefined);
    assert.equal(view.page.body,first);
    await activate("Edit interrupted");
    assert.match(output.at(-1),/interrupted before a result/);
    assert.ok(usage(),"recording activity at the same width keeps the feed");
    await activate("🍫");
    await activate("look");
    await activate("renderer");
    await until(/WebKit window +Draw/);
    await activate("WebKit window");
    await activate("✖");
    const follow=run("Try again");
    old.done("<html>stale</html>");
    stop();
    await assert.rejects(follow,/Interrupted/);
    assert.equal(view.source,first);
    const idle=text(await until("50 tokens"));
    assert.doesNotMatch(idle,/✓ Edit/);
    await activate("Context");
    assert.match(output.at(-1),/50 tokens/);
    const rejected=run("Edit that does not produce HTML");
    const next=workers.at(-1);
    next.done("EDIT");
    await until("Editing");
    next.done("no HTML");
    await assert.rejects(rejected,/did not return/);
    await activate("150 tokens");
    assert.match(output.at(-1),/43 . 4,096.*150 tokens.*3 reported calls.*129 input . 21 output/s);
    assert.equal(workers.length,4);
    session.close();
  `);
});

test("the project serves the saved editor, probes before xterm loads and exports the last complete edit", () => {
  return probeGuide(`
    import { tsImport } from "tsx/esm/api";
    const { openSession } = await tsImport("./site/ui/session.ts",import.meta.url);
    const { route, Service } = await import("./examples/plugins/service/app.mjs");
    for (const [name, files] of Object.entries(examples.plugins)) guide.installPlugin(name,files);
    guide.apply(examples.recipes.qwen, "qwen");
    const files=examples.plugins.service;
    const original=files["index.html"];
    const repaired=original.replace('/book','./tickets?seat=4#pay');
    let proposed, view, run, choice="EDIT";
    const output=[];
    const session=openSession(guide,files,next=>view=next,()=>({
      stop() {},
      async infer(request, preview) {
        if (preview) {
          const saved=view.source;
          preview("<main>partial");
          assert.equal(view.draft,"<main>partial");
          assert.equal(view.source,saved);
          if (view.page) assert.equal(view.page.body,saved);
        }
        return {type:"done",content:request.grammar?choice:proposed,input:100,output:5};
      },
    }));
    assert.equal(view.page.body,original);
    assert.equal(view.source,original);
    const baseline=await until("/health 503");
    const initial=text(baseline);
    const signals=frame=>Object.fromEntries(frame.fragments.flat().flatMap(part=>{
      const change=part.reading?.motion?.signal;
      return change?[[change.name,change.value]]:[];
    }));
    const failing=signals(baseline);
    assert.equal(failing.tests,"2/2");
    assert.equal(failing.health,"running/503");
    assert.match(initial,/Server running/);
    assert.match(initial,/1 warn/);
    assert.match(initial,/2 pass · 2 fail/);
    // [LAW:behavior-not-structure] At the large-font width, Tests and
    // Context must fit beside the readings they describe.
    size.width = 96;
    const fitted = await until("0 tokens");
    size.width = 120;
    assert.match(text(fitted),/WebKit/);
    assert.doesNotMatch(text(fitted),/polled/);
    fitted.commit();
    assert.equal(fitted.lines.length, 2, text(fitted));
    const rows = fitted.lines.map(line => text({ lines: [line] }));
    assert.match(rows[0], /Server running.*Boot · 1 warn.*Tests · 2 pass · 2 fail/);
    assert.match(rows[1], /health 503.*0 tokens.*Context 0/);
    await until(/503 · (?!1\\/1 )([0-9]+)\\/\\1 failed/);
    assert.deepEqual(signals(await draw()),failing);
    const brokenZip = unzipSync(new Uint8Array(guide.download().bytes));
    assert.equal(strFromU8(brokenZip["plugins/service/index.html"]),original);
    session.navigate("/book");
    assert.equal(view.page.status,404);
    session.attach(execute=>{
      run=execute;
      return { columns:96, begin(){}, close(){}, write(line){output.push(line)}, submit:execute };
    });
    assert.match(output.join("\\n"),/hour\\. Nobody/);
    const action=async(label)=>{
      const frame=await until(label);
      const link=frame.lines.flat().find(c=>c.link?.label.includes(label))?.link;
      assert.ok(link,"Expected action "+label+" on "+text(frame));
      assert.equal(await guide.activate(link.url),null);
      return link;
    };
    const monitored = new Service(original,"");
    const priorResults=monitored.results;
    assert.match(monitored.control("results"),/FAIL  Ticket link/);
    assert.equal(priorResults,monitored.results);
    await action("Tests ·");
    assert.match(output.at(-1),/Latest test results.*FAIL  Ticket link/s);
    await action("Run tests");
    assert.match(output.at(-1),/Test · index.html.*FAIL  Ticket link/s);
    const before=monitored.snapshot();
    assert.match(monitored.control("probe"),/503 .*degraded/);
    assert.equal(monitored.probes,before.probes+1);
    assert.equal(monitored.failures,before.failures+1);
    await action("/health");
    assert.match(output.at(-1),/503 .*degraded/);
    await action("Server running");
    assert.match(output.at(-1),/Routes.*GET .tickets.*Recent requests.*GET .book → 404/s);
    await action("Restart");
    assert.equal(view.page.body,original);
    await action("Server running");
    await action("Stop server");
    assert.equal(view.page,null);
    await until("/health offline");
    await action("/health");
    assert.match(output.at(-1),/No response · server stopped/);
    await action("Server stopped");
    await action("Start server");
    assert.equal(view.page.body,original);
    await until("/health 503");
    proposed='<!doctype html><link rel="stylesheet" href="poster.css"><body><main><h1>Nothing to click</h1></main></body>';
    await run("Remove all links");
    const broken=await until("Server failed");
    assert.equal(signals(broken).server,"failed");
    const crash=text(broken);
    assert.match(crash,/1 err/);
    assert.equal(view.page,null);
    await action("/health");
    assert.match(output.at(-1),/No response · server failed/);
    await action("Server failed");
    assert.match(output.at(-1),/ERROR/);
    await action("Start server");
    assert.match(output.at(-1),/Startup aborted/);
    const logs=await action("Boot");
    assert.match(output.at(-1),/ERROR/);
    await action("Undo index.html");
    assert.equal(view.previous,undefined);
    assert.match(output.at(-1),/Restored index.html.*FAIL/s);
    assert.equal(strFromU8(unzipSync(new Uint8Array(guide.download().bytes))["plugins/service/index.html"]),original);
    assert.equal(view.page.body,original);
    const restored=text(await until("/health 503"));
    assert.doesNotMatch(restored,/Undo index.html/);
    assert.match(restored,/2 pass · 2 fail/);
    proposed=repaired;
    await run("Repair the link");
    assert.equal(view.source,repaired);
    assert.equal(view.page.body,repaired);
    assert.equal(view.draft,undefined);
    const green=await until("/health 200");
    assert.match(text(green),/Boot · Clean.*4 pass · 0 fail/);
    assert.deepEqual(signals(green),{server:"running",boot:"0/0",tests:"4/0",health:"running/200"});
    await action("/health");
    assert.match(output.at(-1),/200 .*ready/);
    await action("Tests ·");
    assert.doesNotMatch(output.at(-1),/FAIL/);
    await action("Run tests");
    assert.equal(output.at(-1).split("PASS").length-1,4);
    await until("✓ Edit");
    assert.match(text(await until("420 tokens")),/100\\/4,096/);
    await action("Context");
    assert.match(output.at(-1),/100 . 4,096.*420 tokens.*4 reported calls.*400 input . 20 output/s);
    const bundle = unzipSync(new Uint8Array(guide.download().bytes));
    assert.equal(strFromU8(bundle["config.json5"]),examples.recipes.qwen);
    assert.equal(strFromU8(bundle["plugins/service/index.html"]),view.page.body);
    assert.equal(strFromU8(bundle["plugins/service/app.mjs"]),example("plugins/service/app.mjs"));
    assert.equal(strFromU8(bundle["plugins/service/html.mjs"]),example("plugins/service/html.mjs"));
    session.navigate(route("./tickets?seat=4#pay"));
    assert.equal(view.page.status,200);
    assert.match(view.page.body,/Box office open/);
    await action("Boot");
    assert.match(output.at(-1),/INFO.*Listening/);
    assert.doesNotMatch(output.at(-1),/WARN|ERROR/);
    await action("✓ Edit");
    assert.match(output.at(-1),/Edit index.html.*returned.*Saved index.html/s);
    await action("Undo index.html");
    assert.deepEqual(signals(await until("/health 503")),failing);
    proposed=original.replace("<h1>Afterglow</h1>","");
    await run("Remove the event name");
    assert.equal(signals(await until("1 pass · 3 fail")).boot,"2/0");
    proposed=repaired.replace("<h1>Afterglow</h1>","");
    await run("Fix just the ticket link");
    const partial=signals(await until("2 pass · 2 fail"));
    assert.equal(partial.tests,"2/2");
    assert.equal(partial.health,"running/503");
    assert.equal(partial.boot,"1/0");
    proposed=original;
    await run("Restore the initial site");
    await until("Boot · 1 warn");
    choice="TEST"; proposed="Some checks failed.";
    await run("Check the site");
    const failedTool=await until("✓ Test · fail");
    const evidence=motion(failedTool,"✓ Test").trace;
    assert.equal(evidence.target,"tests");
    assert.equal(evidence.result,"fail");
    assert.equal(motion(failedTool,"Tests ·").signal.name,evidence.target);
    await action("/health");
    assert.deepEqual(motion(await draw(),"✓ Test").trace,evidence,"manual checks don't originate calls");
    await action("✓ Test");
    assert.match(output.at(-1),/Test index.html.*returned.*FAIL  Ticket link/s);
    choice="SOURCE"; proposed="This is a homepage.";
    await run("Read the file");
    assert.equal(motion(await until("✓ Read"),"✓ Read")?.trace,undefined);
    await action("✓ Read");
    assert.match(output.at(-1),/Read index.html.*returned.*Afterglow/s);
    choice="EDIT"; proposed="<main>partial";
    await assert.rejects(run("Make an incomplete edit"), /complete HTML page/);
    assert.equal(view.source,original);
    assert.equal(strFromU8(unzipSync(new Uint8Array(guide.download().bytes))["plugins/service/index.html"]),original);
    proposed='<!doctype html><body>Missing stylesheet</body>';
    await assert.rejects(run("Remove the stylesheet"), /complete HTML page/);
    assert.equal(view.source,original);
    proposed=original+'<p class="';
    await assert.rejects(run("Add a paragraph"), /complete HTML page/);
    assert.equal(view.page.body,original);
    session.close();
    guide.apply(examples.recipes.qwen,"qwen");
    const fresh = openSession(guide,files,next=>view=next,()=>({stop(){}}));
    assert.ok(await guide.activate(logs.url));
    assert.doesNotMatch(text(await until("/health 503")),/Undo index.html/);
    fresh.close();

    const decoy=new Service(original.replace('<a ', '<a data-href="/tickets" '),'');
    assert.equal(decoy.get("/health").status,503);
    assert.equal(decoy.get(decoy.app.href).status,404);
    const nav=new Service(repaired.replace('<main>','<a href="/">Home</a><main>').replace('Afterglow</h1>', '<i>Afterglow</i></h1>'),'');
    assert.equal(nav.get("/health").status,200);
    assert.ok(nav.results.every(test=>test.passed));

    // An aggregate scans the whole Claude projects directory. A fresh live
    // source must be empty even if another session was just billing tokens.
    const totals = "{root:{h:['model','today']}}";
    guide.apply(totals, 64);
    assert.ok(!text(await until("tokens")).includes("(0 tokens)"));
    guide.apply(totals, "claude");
    assert.ok(text(await until("tokens")).includes("(0 tokens)"));
    guide.record([{ at: Date.now(), kind:"response", message:"m", request:"r", calls:[], model:"claude-sonnet-4-6",
      usage:{ input_tokens:33,output_tokens:11,cache_read_input_tokens:0,cache_creation_input_tokens:0 } }]);
    await until("44 tokens");
    guide.apply(totals, "qwen");
    assert.ok(text(await until("tokens")).includes("(0 tokens)"));

    guide.apply(examples.recipes.claude, "claude");
    guide.record([{ at: Date.now(), kind:"response", calls: [{id:"a",name:"Grep"}], model:"claude-sonnet-4-6" }]);
    const observed = text(await until("Grep"));
    assert.doesNotMatch(observed, /Qwen|Test|Read|Opus/);
    guide.record([{ at: Date.now(), kind:"result", ids:["a"] }]);
    await until("✓ Grep");
    guide.apply(examples.recipes.claude, "claude");
    assert.doesNotMatch(text(await draw()), /Grep/);
    guide.apply(examples.recipes.session, 0);
    assert.doesNotMatch(text(await until("Opus")), /Qwen|Grep/);
  `);
});
