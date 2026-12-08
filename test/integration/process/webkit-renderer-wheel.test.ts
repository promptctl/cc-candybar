import { LOOP_NAMES } from "../../../src/themes";
import { processes } from "../../../scripts/bench/visible-window/resources";
import fs from "node:fs";
import { createInterface } from "node:readline";
import { SESSION_FILES } from "../../../src/daemon/foundations/session-files.js";
import {
  picksOf,
  readSessionConfig,
} from "../../../src/config/session-config.js";
import { execFileSync, spawn } from "node:child_process";
import path from "node:path";
import { daemonArgs } from "../../../src/daemon/acquire";
import { TEST_ENV, tmuxReport } from "../../helpers/session-environment";
import { endpointOf } from "../../../scripts/lib/daemon/wire";
import { frameRequest, renderBody } from "../../helpers/daemon-e2e";
import { spawnIsolatedDaemon } from "../../helpers/spawn-isolated-daemon";
import { atTestEnd, eventually, testDir } from "../../helpers/test-end";
import { glyphProbe, verifyGlyphPaint } from "../../helpers/webkit-glyph-paint";
import { stagePanel, windowStats } from "../../helpers/packaged-webkit";

(process.platform === "darwin" ? test : test.skip)(
  "the visible WebKit wheel paints between host inputs and accepts a speed click",
  async () => {
    const metrics = process.env.CANDYBAR_WINDOW_METRICS_DIR;
    const root = testDir("ccb-wheel-");
    const { bundle, assets, probe } = stagePanel(
      root,
      [
        fs.readFileSync("test/fixtures/webkit-wheel-probe.js", "utf8"),
        glyphProbe(),
      ].join("\n"),
    );
    fs.writeFileSync(
      path.join(assets, "fixture-terminal"),
      "146 columns, 36 rows",
    );
    const config = path.join(root, "wheel.json");
    const marker = "wheel-visible-fixture";
    fs.writeFileSync(
      config,
      JSON.stringify({
        globals: {
          renderer: "web",
          webSpeed: "5x",
          transitions: false,
          menuTimeout: 120,
        },
        segments: { mark: { template: marker } },
        root: { h: ["mark"] },
      }),
    );
    const socket = path.join(root, "tty");
    const tty = (...args: string[]) =>
      execFileSync("tmux", ["-S", socket, ...args], {
        encoding: "utf8",
      }).trim();
    const info = tty(
      "-f",
      "/dev/null",
      "new-session",
      "-d",
      "-s",
      "wheel",
      "-x",
      "146",
      "-y",
      "36",
      "-P",
      "-F",
      "#{pid} #{pane_id}",
      "sleep 900",
    );
    atTestEnd("the private wheel terminal", () =>
      tty("kill-session", "-t", "=wheel"),
    );
    const match = /^(\d+) (%\d+)$/.exec(info);
    if (!match) throw new Error("invalid private tmux session: " + info);
    const client = spawn(
      "python3",
      ["test/fixtures/attached-terminal.py", socket, "wheel"],
      { stdio: ["ignore", "ignore", "pipe"] },
    );
    let terminalError = "";
    client.stderr.on("data", (chunk) => (terminalError += chunk));
    atTestEnd("the private attached terminal client", () => client.kill());
    await eventually(
      () => {
        if (client.exitCode !== null)
          throw new Error("private terminal exited: " + terminalError);
        return (
          tty("list-clients", "-F", "#{client_width} #{client_height}") ===
          "146 36"
        );
      },
      () => "private terminal attachment",
    );
    const daemon = await spawnIsolatedDaemon("wh", (env) => ({
      bin: process.execPath,
      args: daemonArgs(path.resolve("dist/index.mjs"), env),
    }));
    const body = {
      ...renderBody(marker, root, { termCols: 146, termRows: 36 }, [
        "cc-candybar",
        "--config",
        config,
      ]),
      ...tmuxReport(
        { socket, server: Number(match[1]), pane: match[2]!, truecolor: "1" },
        { ...TEST_ENV, CC_CANDYBAR_NAME: "wheel" },
      ),
    };
    const show = (script: string) => probe(marker, script);
    const stats = () => show("return opener.wheelStats");
    const click = async (text: string) => {
      await eventually(
        async () =>
          (await show(
            `const el=opener.wheelButton(document,${JSON.stringify(text)});if(!el)return false;el.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,button:0}));return true;`,
          )) === true,
        () => "clickable " + text,
      );
    };
    const trace = process.env.CANDYBAR_WHEEL_TRACE_DIR;
    let completed = false;
    atTestEnd("the wheel fixture observations", () => {
      if (completed) return;
      const log = fs.readFileSync(endpointOf(daemon.sockPath).log, "utf8");
      const panes = tty(
        "list-panes",
        "-a",
        "-F",
        "#{pane_id} #{window_layout} #{pane_start_command}",
      );
      const clients = tty(
        "list-clients",
        "-F",
        "#{client_pid} #{client_width}x#{client_height} #{client_session}",
      );
      throw new Error(
        [tty("-V"), clients, panes, terminalError, log.slice(-12000)].join(
          "\n",
        ),
      );
    });
    await frameRequest(daemon.sockPath, {
      ...body,
      client: { kind: "node", bundle, source: null },
    });
    await eventually(
      async () =>
        ((await probe(marker, "", "geometry")) as { visible: boolean }).visible,
      () => "the live wheel panel to order above its reserved terminal cells",
    );
    for (const label of ["🍫", "🎨 look •"]) await click(label);
    await eventually(
      async () =>
        (await show(
          "const bar=document.querySelector('main');return bar.textContent.includes('✨ effect') && bar.children.length >= 3 && parseFloat(getComputedStyle(bar).lineHeight) === 16 && bar.clientHeight >= bar.children.length * 16",
        )) === true,
      () =>
        "a menu viewport tall enough to capture all three glyph fixture rows",
    );
    await show(
      "await document.fonts.load(getComputedStyle(document.querySelector('main')).fontSize + ' Candybar Powerline', '\uE0B0'); await document.fonts.ready; return true",
    );
    const glyphs = await verifyGlyphPaint(
      probe,
      marker,
      metrics ? { source: assets, destination: metrics } : undefined,
    );
    if (trace)
      fs.writeFileSync(
        path.join(trace, "glyphs.json"),
        JSON.stringify(glyphs, null, 2),
      );
    for (const label of ["✨ effect", "☐ wheel"]) await click(label);
    await eventually(
      async () =>
        (await show(
          "return document.querySelector('main').textContent.includes('☑ 1 wheel')",
        )) === true,
      () => "the host's accepted wheel selection",
    );
    await click("✨ effect");
    await eventually(
      async () =>
        (await show("return !!document.querySelector('main.painted')")) ===
        true,
      () => "the local color paints",
    );
    // Closing the picker resizes the native panel. Start the steady-state
    // interval only after WebKit paints frames at the settled height.
    const initialSamples = ((await stats()) as WheelStats).samples;
    await eventually(
      async () =>
        (await show(
          "return !!document.querySelector('main.painted') && !document.querySelector('main').textContent.includes('☑ 1 wheel')",
        )) === true &&
        ((await stats()) as WheelStats).samples >= initialSamples + 3,
      () => "the closed effect picker and three painted wheel samples",
    );
    const lateCounters: { n: number; drawn: number }[] = [];
    const engines = async () => {
      // The host reports a missed 100 ms public stats deadline. The same
      // numbered renderer answer can still reach the relay after that.
      const previous = Number(
        await show("return opener.wheelCounterReply?.n ?? -1"),
      );
      let late: { n: number; drawn: number } | undefined;
      const snapshot = await windowStats(daemon.sockPath, async (name) => {
        if (name !== "wheel~webkit") return false;
        const reply = (await show(
          "return opener.wheelCounterReply ?? null",
        )) as typeof late | null;
        if (!reply || reply.n <= previous) return false;
        late = reply;
        lateCounters.push(reply);
        return true;
      });
      return {
        rendererPids: snapshot.renderers.flatMap((renderer) =>
          renderer.process.kind === "process"
            ? [renderer.process.memory.pid]
            : [],
        ),
        pushed: snapshot.frameFeeds.pushed,
        feeds: snapshot.frameFeeds.subscribers,
        drawn: Object.fromEntries(
          snapshot.renderers.map((renderer) => {
            if (renderer.process.kind === "not-running")
              return [renderer.name, "stopped"];
            if (renderer.stats.kind === "failed") {
              if (renderer.name === "wheel~webkit" && late)
                return [renderer.name, late.drawn];
              throw Error(renderer.name + ": " + renderer.stats.reason);
            }
            return [renderer.name, renderer.stats.value.framesDrawn];
          }),
        ),
      };
    };
    const observePaint = async (ms: number) =>
      (await show(`
        const main=document.querySelector("main"), children=[...main.querySelectorAll("[data-run]")];
        const mutations=[];const watch=new MutationObserver(records=>mutations.push(...records));
        watch.observe(main,{childList:true,attributes:true,characterData:true,subtree:true});
        const start=structuredClone(opener.wheelStats);
        const t=performance.now();
        await new Promise(resolve=>setTimeout(resolve,${ms}));
        const fixedWindow={ms:performance.now()-t,samples:opener.wheelStats.samples-start.samples};
        while (opener.wheelStats.samples - start.samples < 3)
          await new Promise(resolve=>requestAnimationFrame(resolve));
        const durationMs=performance.now()-t;
        watch.disconnect();
        return {start,end:structuredClone(opener.wheelStats),fixedWindow,durationMs,added:mutations.reduce((n,r)=>n+r.addedNodes.length,0),
          attributes:mutations.filter(r=>r.type==="attributes").length,
          retained:children.every(node=>node.isConnected), view:main.className};`)) as {
        start: WheelStats;
        end: WheelStats;
        durationMs: number;
        fixedWindow: { ms: number; samples: number };
        added: number;
        attributes: number;
        retained: boolean;
        view: string;
      };
    const enginesBefore = await engines();
    const observed = await observePaint(350);
    const enginesAfter = await engines();
    expect(enginesBefore.drawn["wheel~webkit"]).toEqual(expect.any(Number));
    expect(enginesBefore.feeds).toBe(0);
    expect(enginesAfter).toEqual(enginesBefore);
    const windowInfo = (await probe(marker, "", "geometry")) as {
      number: number;
      visible: boolean;
      width: number;
    };
    expect(windowInfo.visible).toBe(true);
    const recordVisibleFrames = async (file: string) => {
      if (!trace) return;
      const capture = spawn(
        path.join(root, "bin/cc-candybar-window"),
        ["capture", String(windowInfo.number)],
        { stdio: "pipe" },
      );
      atTestEnd("the compositor observer", () => capture.stdin.end());
      const finished = new Promise<void>((resolve, reject) =>
        capture.once("close", (code) =>
          code === 0 ? resolve() : reject(new Error("capture exited " + code)),
        ),
      );
      void finished.catch(() => {});
      const hashes = new Set<number>();
      const lines: string[] = [];
      let failure = "";
      const input = createInterface({ input: capture.stdout });
      input.on("line", (line) => {
        const event = JSON.parse(line);
        lines.push(line);
        if (typeof event.colorHash === "number") hashes.add(event.colorHash);
        if (event.kind === "captureUnavailable") failure = event.reason;
      });
      capture.stderr.on("data", (chunk) => (failure += chunk));
      try {
        await eventually(
          () => {
            if (failure || capture.exitCode !== null)
              throw new Error("compositor trace: " + failure);
            return hashes.size >= 8;
          },
          () => `eight distinct visible color samples for ${file}`,
        );
      } finally {
        capture.stdin.end();
        await finished;
        fs.writeFileSync(path.join(trace, file), lines.join("\n") + "\n");
      }
    };
    await recordVisibleFrames("visible.jsonl");
    let pixelError: number;
    await show(
      "opener.wheelFreeze.active=true; await new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))); return true",
    );
    try {
      await probe(marker, "", "painted");
      const observedRows = await show(
        `window.wheelReference=opener.CandybarGlyphFixture.reference(document.querySelector("main"),opener.wheelFreeze.rows);return wheelReference.observed`,
      );
      pixelError = (await probe(marker, "", "reference")) as number;
      for (const destination of [trace, metrics]) {
        if (!destination) continue;
        fs.mkdirSync(destination, { recursive: true });
        fs.writeFileSync(
          path.join(destination, "wheel-reference.json"),
          JSON.stringify({ meanRgbError: pixelError, rows: observedRows }),
        );
        for (const name of ["painted", "reference"])
          fs.copyFileSync(
            path.join(assets, name + ".png"),
            path.join(destination, name + ".png"),
          );
      }
      expect(pixelError).toBeLessThan(0.01);
    } finally {
      await show(
        "window.wheelReference?.close();opener.wheelFreeze.active=false;return true",
      );
    }
    expect(observed.end.samples - observed.start.samples).toBeGreaterThan(2);
    expect(observed.end.changed - observed.start.changed).toBeGreaterThan(0);
    expect(observed).toMatchObject({
      added: 0,
      attributes: 0,
      retained: true,
    });
    expect(observed.end.paletteWrites - observed.start.paletteWrites).toBe(
      2 * (observed.end.samples - observed.start.samples),
    );
    expect(observed.end.views - observed.start.views).toBe(0);
    expect(observed.end.frames - observed.start.frames).toBe(0);
    expect(observed.end.frameBytes - observed.start.frameBytes).toBe(0);
    const activations = ((await stats()) as WheelStats).activations;
    const stepped =
      await show(`const row=[...document.querySelectorAll('.row')].find(r=>r.textContent.includes('WebKit window speed'));
        const items=[...row.children], label=items.findIndex(el=>el.textContent.includes("WebKit window speed"));
        const step=items.slice(label+1).find(el=>el.matches('[role=button]')&&el.textContent.includes('▶'));
        if (!step) throw Error(row.textContent);step.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,button:0}));return true;`);
    expect(stepped).toBe(true);
    await eventually(
      async () =>
        ((await stats()) as WheelStats).activations === activations + 1,
      () => "one accepted speed click",
    );
    const configFile = path.join(
      daemon.stateDir,
      "sessions",
      marker,
      SESSION_FILES.config,
    );
    const speed = () =>
      picksOf(
        readSessionConfig(
          fs.existsSync(configFile)
            ? fs.readFileSync(configFile, "utf8")
            : null,
        ),
      ).get("webSpeed");
    await eventually(
      () => speed() === "10x",
      () => "the host to persist the single 5x to 10x step",
    );
    const afterSpeed = ((await stats()) as WheelStats).samples;
    await eventually(
      async () => ((await stats()) as WheelStats).samples > afterSpeed + 2,
      () => "the moving wheel after the speed change",
    );
    // Each picker press must preserve authored order in the accepted host
    // setting. Close the picker before sampling the fully stacked Look menu.
    const ordered = ["wheel"];
    await click("✨ effect");
    // The speed press already committed. A release (and its compatibility
    // click) landing on a newly exposed loop cannot activate that target.
    const afterOpening = ((await stats()) as WheelStats).activations;
    await eventually(
      async () =>
        (await show(`
      const next=opener.wheelButton(document,"☐ sparkle");
      if(!next)return false;
      next.dispatchEvent(new PointerEvent("pointerup",{bubbles:true,button:0}));
      next.dispatchEvent(new MouseEvent("click",{bubbles:true,button:0})); return true;`)) ===
        true,
      () => "a release on a different control after revision",
    );
    expect(((await stats()) as WheelStats).activations).toBe(afterOpening);
    for (const loop of LOOP_NAMES.filter((name) => name !== "wheel")) {
      await click("☐ " + loop);
      ordered.push(loop);
      const selected = "☑ " + ordered.length + " " + loop;
      await eventually(
        async () =>
          (await show(
            `return Boolean(opener.wheelButton(document,${JSON.stringify(selected)}))`,
          )) === true,
        () => "accepted " + selected,
      );
    }
    const stack = () =>
      picksOf(readSessionConfig(fs.readFileSync(configFile, "utf8"))).get(
        "effect",
      );
    await eventually(
      () => stack() === ordered.join("+"),
      () => "the persisted seven-loop stack in authored order",
    );
    await click("✨ effect");
    const stackStart = ((await stats()) as WheelStats).samples;
    await eventually(
      async () =>
        (await show(
          "return !!document.querySelector('main.painted') && !document.body.textContent.includes('☑ 1 wheel') && document.body.textContent.includes('local display')",
        )) === true && ((await stats()) as WheelStats).samples > stackStart + 2,
      () => "the local spinner and seven painted loops",
    );
    const stackHost = await engines();
    const hostProcesses = [daemon.child.pid!, ...stackHost.rendererPids];
    const services = metrics
      ? ((await probe(marker, "", "processes")) as Partial<
          Record<"content" | "gpu" | "network", number>
        >)
      : {};
    const measured = [
      ...new Set([...hostProcesses, ...Object.values(services)]),
    ];
    const usage = async () =>
      (await processes(measured)).filter(
        (row) => measured.includes(row.pid) || row.name === "WindowServer",
      );
    const beforeCpu = metrics ? await usage() : undefined;
    const all = await observePaint(metrics ? 2000 : 350);
    const afterCpu = metrics ? await usage() : undefined;
    expect(await engines()).toEqual(stackHost);
    expect(all).toMatchObject({ added: 0, attributes: 0, retained: true });
    expect(all.end.paletteWrites - all.start.paletteWrites).toBe(
      2 * (all.end.samples - all.start.samples),
    );
    expect(all.end.samples - all.start.samples).toBeGreaterThan(2);
    expect(all.end.changed - all.start.changed).toBeGreaterThan(0);
    expect(all.end.views - all.start.views).toBe(0);
    expect(all.end.frames - all.start.frames).toBe(0);
    expect(all.end.frameBytes - all.start.frameBytes).toBe(0);
    if (metrics) {
      fs.mkdirSync(metrics, { recursive: true });
      fs.writeFileSync(
        path.join(metrics, "catalogue.json"),
        JSON.stringify(
          {
            ordered,
            hostProcesses,
            webKitServices: services,
            sharedServices: ["gpu", "network", "WindowServer"],
            unobservedServices: ["content", "gpu", "network"].filter(
              (key) => !(key in services),
            ),
            beforeCpu,
            afterCpu,
            sample: all,
            engines: stackHost,
            lateCounters,
            glyphs,
            sampleClock: "WebKit local paint",
            cpuClock: "process accumulators in milliseconds",
          },
          null,
          2,
        ),
      );
    }
    await recordVisibleFrames("stack-visible.jsonl");
    tty("split-window", "-d", "-h", "-l", "62", "-t", match[2]!, "sleep 900");
    const columns = Number(
      tty("display-message", "-p", "-t", match[2]!, "#{pane_width}"),
    );
    expect(columns).toBeGreaterThan(0);
    expect(columns).toBeLessThan(146);
    await frameRequest(daemon.sockPath, {
      ...body,
      termCols: columns,
      client: { kind: "node", bundle, source: null },
    });
    await eventually(
      async () =>
        ((await probe(marker, "", "geometry")) as { width: number }).width <
        windowInfo.width,
      () => "resized window after splitting the source terminal",
    );
    tty("new-window", "-n", "cover", "-t", "=wheel", "sleep 900");
    await eventually(
      async () =>
        !((await probe(marker, "", "geometry")) as { visible: boolean })
          .visible,
      () => "hidden panel",
    );
    const hidden = await show(
      "const a=opener.wheelStats.samples;await new Promise(r=>setTimeout(r,180));return opener.wheelStats.samples-a;",
    );
    expect(hidden).toBe(0);
    tty("select-window", "-t", match[2]!);
    await eventually(
      async () =>
        ((await probe(marker, "", "geometry")) as { visible: boolean }).visible,
      () => "the uncovered WebKit window",
    );
    const resumed = ((await stats()) as WheelStats).samples;
    await eventually(
      async () => ((await stats()) as WheelStats).samples > resumed + 1,
      () => "wheel paint after resuming",
    );
    if (trace)
      fs.writeFileSync(
        path.join(trace, "wheel.json"),
        JSON.stringify(
          {
            observed,
            window: windowInfo,
            meanRgbError: pixelError,
            engines: enginesAfter,
            speed: speed(),
            resizedColumns: columns,
            hiddenSamples: hidden,
            resumed: await stats(),
          },
          null,
          2,
        ),
      );
    const attachment = () =>
      show(
        `return opener.testAttachments.get(${JSON.stringify(marker)}).attachment`,
      );
    const beforeLoss = await attachment();
    expect(await probe(marker, "", "close")).toBe(true);
    await eventually(
      async () => (await attachment()) !== beforeLoss,
      () => "a fresh window attachment with the seven-loop selection",
    );
    expect(stack()).toBe(ordered.join("+"));
    const beforeRecovery = ((await stats()) as WheelStats).samples;
    await eventually(
      async () => ((await stats()) as WheelStats).samples > beforeRecovery + 2,
      () => "local paints in the replacement window",
    );
    completed = true;
  },
  120000,
);

interface WheelStats {
  readonly views: number;
  readonly samples: number;
  paletteWrites: number;
  readonly changed: number;
  readonly activations: number;
  readonly frames: number;
  readonly frameBytes: number;
}
