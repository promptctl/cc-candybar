import { LOOP_NAMES } from "../../../src/themes";
import fs from "node:fs";
import { createInterface } from "node:readline";
import { hostOf } from "../../../scripts/lib/host";
import { sessionsDir } from "../../../src/daemon/paths";
import { SessionDirs } from "../../../src/daemon/session-dirs";
import { sessionIdOf } from "../../../src/daemon/foundations/session-id";
import { SESSION_FILES } from "../../../src/daemon/foundations/session-files.js";
import {
  picksOf,
  readSessionConfig,
} from "../../../src/config/session-config.js";
import { spawn } from "node:child_process";
import path from "node:path";
import { daemonArgs } from "../../../src/daemon/acquire";
import { windowTerminal } from "../../helpers/window-terminal";
import { endpointOf } from "../../../scripts/lib/daemon/wire";
import { frameRequest, renderBody } from "../../helpers/daemon-e2e";
import {
  prepareIsolatedDaemonEnv,
  spawnDaemonWithEnv,
} from "../../helpers/spawn-isolated-daemon";
import { atTestEnd, eventually, testDir } from "../../helpers/test-end";
import { glyphProbe, verifyGlyphPaint } from "../../helpers/webkit-glyph-paint";
import {
  stagePanelWithCover,
  testWithVisiblePanels,
  windowStats,
} from "../../helpers/packaged-webkit";
import { processes } from "../../../scripts/bench/visible-window/resources";
import { sendRender } from "../../../scripts/lib/daemon/requests";
import { RENDER_BUDGETS } from "../../../src/daemon/client";
import { ClientTimeoutError } from "../../../src/daemon/foundations/protocol";
import { TEST_ENV } from "../../helpers/session-environment";
import { decodeAnsi } from "@promptctl/rich-js";
import { setTimeout as delay } from "node:timers/promises";
import os from "node:os";

type ScreenLockStatus = "locked" | "unlocked" | "unknown";

testWithVisiblePanels(
  "the visible WebKit wheel paints between host inputs and accepts a speed click",
  async () => {
    const metrics = process.env.CANDYBAR_WINDOW_METRICS_DIR;
    const menuTimeout = metrics ? 480 : 120;
    const existing = new Set(
      metrics ? (await processes([])).map((p) => p.pid) : [],
    );
    const trace = process.env.CANDYBAR_WHEEL_TRACE_DIR;
    if (trace) fs.mkdirSync(trace, { recursive: true });
    const root = testDir("ccb-wheel-");
    const { bundle, assets, probe } = stagePanelWithCover(
      root,
      [
        fs.readFileSync("test/fixtures/webkit-wheel-probe.js", "utf8"),
        glyphProbe(),
      ].join("\n"),
    );
    const config = path.join(root, "wheel.json");
    const marker = "wheel-visible-fixture";
    fs.writeFileSync(
      config,
      JSON.stringify({
        globals: {
          renderer: "web",
          webSpeed: "5x",
          webTransitions: false,
          menuTimeout,
        },
        segments: { mark: { template: marker } },
        root: { h: ["mark"] },
      }),
    );
    const terminal = await windowTerminal(root, "wheel");
    const { tty, pane } = terminal;
    // This fixture opens directly into the expanded Look menu.
    terminal.paintFooter(12);
    const daemon = prepareIsolatedDaemonEnv("wh");
    // [LAW:no-ambient-temporal-coupling] Start with Look restored. This
    // measures paint and speed clicks, independent of how long the initial
    // WebKit attachment occupies the mailbox during menu navigation.
    const dirs = new SessionDirs(sessionsDir(hostOf(daemon.env)), {
      now: Date.now,
    });
    const session = sessionIdOf(marker);
    fs.mkdirSync(dirs.dirOf(session), { recursive: true });
    fs.writeFileSync(
      dirs.fileOf(session, SESSION_FILES.state),
      JSON.stringify({ "candybar.menu": "open", "candybar.tab": "look" }),
    );
    if (metrics) {
      fs.mkdirSync(metrics, { recursive: true });
      daemon.env.CANDYBAR_BENCH_DIR = metrics;
      daemon.env.NODE_OPTIONS =
        "--require " +
        JSON.stringify(
          path.resolve("scripts/bench/visible-window/process-sample.cjs"),
        );
    }
    await spawnDaemonWithEnv(daemon.env, (env) => ({
      bin: process.execPath,
      args: daemonArgs(path.resolve("dist/index.mjs"), env),
    }));
    const body = {
      ...renderBody(marker, root, { termCols: 146, termRows: 36 }, [
        "cc-candybar",
        "--config",
        config,
      ]),
      ...terminal.hints,
    };
    const show = (script: string) => probe(marker, script, "opener");
    const stats = () => show("return opener.wheelStats");
    const waitForMenuViewport = async () => {
      type MenuViewport = {
        ready: boolean;
        text: string;
        children: number;
        clientHeight: number;
        requiredHeight: number;
        lineHeight: string;
        fontSize: string;
        bounds: { x: number; y: number; width: number; height: number } | null;
      };
      let last: MenuViewport | undefined;
      // [LAW:no-ambient-temporal-coupling] The test-end poll owns this real WebKit wait; retain the last layout for its failure report.
      await eventually(
        async () => {
          last =
            (await show(`const bar=document.querySelector('main');const style=bar&&getComputedStyle(bar);const rect=bar?.getBoundingClientRect();const children=bar?.children.length??0;const lineHeight=style?.lineHeight??'';return {
            ready:Boolean(bar&&bar.textContent.includes('✨ effect')&&children>=3&&parseFloat(lineHeight)===16&&bar.clientHeight>=children*16),
            text:bar?.textContent.slice(0,160)??'',
            children,
            clientHeight:bar?.clientHeight??0,
            requiredHeight:children*16,
            lineHeight,
            fontSize:style?.fontSize??'',
            bounds:rect?{x:rect.x,y:rect.y,width:rect.width,height:rect.height}:null
          }`)) as MenuViewport;
          return last.ready;
        },
        () =>
          `menu viewport tall enough for glyph capture; last=${JSON.stringify(last)}`,
      );
    };
    const click = async (text: string) => {
      await eventually(
        async () =>
          (await show(
            `const el=opener.wheelButton(document,${JSON.stringify(text)});if(!el)return false;el.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,button:0}));return true;`,
          )) === true,
        () => "clickable " + text,
      );
    };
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
        [tty("-V"), clients, panes, terminal.error(), log.slice(-12000)].join(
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
      () => "the live wheel panel to order above Claude's statusline",
    );
    const windowInfo = (await probe(marker, "", "geometry")) as {
      number: number;
      visible: boolean;
      width: number;
      screenLockStatus: ScreenLockStatus;
      screenNumber: number;
      covered: boolean;
    };
    expect(windowInfo.visible).toBe(true);
    const isPresentable = (geometry: {
      visible: boolean;
      covered: boolean;
      screenLockStatus: ScreenLockStatus;
    }) => {
      // [LAW:no-silent-failure] A missing lock observation cannot skip the panel's progress assertions.
      if (geometry.screenLockStatus === "unknown")
        throw new Error(
          "Cannot verify animation visibility: native screen lock state is unknown",
        );
      return (
        geometry.visible &&
        !geometry.covered &&
        geometry.screenLockStatus === "unlocked"
      );
    };
    const panelCanPresent = async () => {
      const geometry = (await probe(marker, "", "geometry")) as {
        visible: boolean;
        covered: boolean;
        screenLockStatus: ScreenLockStatus;
      };
      return isPresentable(geometry);
    };
    // A covered panel cannot accept the picker presses. Exercise coverage
    // below, once the visible panel has a running wheel to suspend.
    await eventually(
      async () =>
        (await panelCanPresent()) &&
        ((await stats()) as WheelStats).panelState === "ready",
      "the native wheel panel to be ready on an unlocked, uncovered display",
    );
    const childVisibility = async () =>
      (await show("return document.visibilityState")) as "hidden" | "visible";
    const expectSamplesAfter = async (
      after: number,
      count: number,
      description: string,
    ) => {
      // Paints are checked only on a panel that can present them.
      await eventually(
        panelCanPresent,
        () => `${description}: the panel to become presentable`,
      );
      await eventually(
        async () => ((await stats()) as WheelStats).samples >= after + count,
        () => description,
      );
    };
    await waitForMenuViewport();
    await show(
      "await document.fonts.load(getComputedStyle(document.querySelector('main')).fontSize + ' Candybar Powerline', '\uE0B0'); await document.fonts.ready; return true",
    );
    // The pictures each glyph comparison took go where this run's observations
    // go. A run with no such place keeps them only if it fails.
    const picturesOfAFailure = () => {
      const made = fs.mkdtempSync(
        path.join(os.tmpdir(), "ccb-glyph-pictures-"),
      );
      atTestEnd(`the glyph pictures in ${made}`, () => {
        if (completed) fs.rmSync(made, { recursive: true, force: true });
      });
      return made;
    };
    const kept = trace || metrics;
    const glyphs = await verifyGlyphPaint(probe, marker, {
      source: assets,
      destination: kept
        ? path.join(kept, "glyph-pictures")
        : picturesOfAFailure(),
    });
    // [LAW:nothing-unseen] The process fixture observes local sampling and
    // output traffic. Only a display capture can speak to presentation.
    const measure = async (effect: string, speed: string) => {
      if (!metrics) return;
      const configB = path.join(
        root,
        "observer-" + (effect === "none" ? "control" : "loops") + ".json",
      );
      fs.writeFileSync(
        configB,
        JSON.stringify({
          globals: { renderer: "native", nativeEngine: "webkit" },
          variables: { echo: { kind: "input", path: "model.display_name" } },
          segments: { echoed: { template: "{{ .echo }}" } },
          root: { h: ["echoed", "settings"] },
        }),
      );
      const ask = {
        ...renderBody(
          "observer",
          root,
          { env: { ...TEST_ENV, CC_CANDYBAR_NAME: "wheel" } },
          ["cc-candybar", "--config", configB],
        ),
        client: { kind: "node" as const, bundle, source: null },
      };
      await frameRequest(daemon.sockPath, ask);
      const snapshot = await windowStats(daemon.sockPath);
      const pids = [
        snapshot.pid,
        ...snapshot.renderers.flatMap((r) =>
          r.process.kind === "process" ? [r.process.memory.pid] : [],
        ),
      ];
      const resources = async () => ({
        at: performance.now(),
        rows: (await processes(pids)).filter(
          (p) => p.name === "WindowServer" || !existing.has(p.pid),
        ),
      });
      const geometry = () => probe(marker, "", "geometry");
      const before = await geometry();
      const start = await show(
        "return opener.wheelInterval.begin(document.querySelector('main'))",
      );
      const readings = [await resources()];
      // [LAW:no-ambient-temporal-coupling] Keep quiet process intervals
      // separate from the neighboring session's changing statusline requests.
      // Allow time for collections after the initial rise in working set.
      const intervals = effect === "none" ? 3 : 12;
      for (let i = 0; i < intervals; i++) {
        await delay(10000);
        readings.push(await resources());
      }
      const end = await show("return opener.wheelInterval.end()");
      const after = await geometry();
      const polls = [];
      for (let i = 0; i < 60; i++) {
        await delay(137);
        const nonce = "second-" + i + "-end";
        // Use the daemon sampler's clock to join completed mailbox turns
        // to each timed poll without changing any production messages.
        const start = Number(process.hrtime.bigint()) / 1e6;
        const reply = await sendRender(
          daemon.sockPath,
          {
            ...ask,
            hookData: {
              ...ask.hookData,
              model: { id: "probe", display_name: nonce },
            },
          },
          "ansi",
          RENDER_BUDGETS.budgetMs,
        ).catch((error: unknown) => {
          if (error instanceof ClientTimeoutError) return null;
          throw error;
        });
        const end = Number(process.hrtime.bigint()) / 1e6;
        const ms = end - start;
        if (
          reply?.ok &&
          "output" in reply &&
          decodeAnsi(reply.output).plain.includes(nonce)
        )
          polls.push({ start, end, ms, ok: true });
        else if (!reply || (!reply.ok && reply.code === "TIMEOUT"))
          polls.push({ start, end, ms, ok: false });
        else
          throw Error(
            "unexpected second-session answer " +
              JSON.stringify(reply).slice(0, 240),
          );
      }
      fs.writeFileSync(
        path.join(metrics, effect === "none" ? "control.json" : "loops.json"),
        JSON.stringify({
          effect,
          speed,
          host: os.cpus()[0]?.model,
          release: os.release(),
          pids,
          before,
          after,
          start,
          end,
          readings,
          intervals,
          polls,
          budgetMs: RENDER_BUDGETS.budgetMs,
          glyphs,
        }),
      );
      if (effect === "none") {
        // A live spinner edits text without invalidating either CSS image.
        expect(end).toMatchObject({ textChanges: expect.any(Number) });
        const first = start as { stats: WheelStats };
        const last = end as { stats: WheelStats; textChanges: number };
        expect(last.textChanges).toBeGreaterThan(0);
        expect(last.stats.paletteWrites - first.stats.paletteWrites).toBe(
          2 * (last.stats.paletteInstalls - first.stats.paletteInstalls),
        );
      }
    };
    await measure("none", "5x");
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
    // Closing the picker resizes the native panel. Start the steady-state
    // interval only after the picker and native presentation state are settled.
    const initialSamples = ((await stats()) as WheelStats).samples;
    await eventually(
      async () =>
        (await show(
          "return !!document.querySelector('main.painted') && !document.querySelector('main').textContent.includes('☑ 1 wheel')",
        )) === true &&
        ((await stats()) as WheelStats).samples >= initialSamples + 3,
      () => "the closed effect picker and three painted wheel samples",
    );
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
    const observePaint = async (ms: number, observeCharacterData = true) => {
      const presentationSamples = [await panelCanPresent()];
      const beginResult = await show(`
        const main=document.querySelector("main");
        opener.candybarTestPaintObservation.begin(main,${observeCharacterData});
        return {start:structuredClone(opener.wheelStats)};`);
      if (!beginResult || typeof beginResult !== "object")
        throw new Error("the WebKit paint observer did not start");
      const began = beginResult as {
        start: WheelStats;
      };
      // [LAW:no-ambient-temporal-coupling] The test process owns the short observation interval while the attached WebKit child paints.
      const presentationDeadline = Date.now() + ms;
      const observePresentation = async () => {
        do {
          presentationSamples.push(await panelCanPresent());
          if (Date.now() < presentationDeadline)
            await new Promise((resolve) => setTimeout(resolve, 25));
        } while (Date.now() < presentationDeadline);
        presentationSamples.push(await panelCanPresent());
      };
      await Promise.all([
        new Promise((resolve) => setTimeout(resolve, ms)),
        observePresentation(),
      ]);
      const observed = (await show(`
        const observation=opener.candybarTestPaintObservation.finish();
        return {end:structuredClone(opener.wheelStats),observation};`)) as {
        end: WheelStats;
        observation: {
          mutationsComplete: boolean;
          mutations: {
            sequence: number;
            type: string;
            added?: number;
            name?: string | null;
            tag?: string;
            id?: string;
            className?: string;
            oldValue?: string | null;
            value?: string | null;
            parentClass?: string | null;
            row?: string | null;
            run?: string | null;
          }[];
          added: number;
          characterDataChanges: number | null;
          characterDataObserved: boolean;
          retained: boolean;
          view: string;
        };
      };
      const attributeMutations = observed.observation.mutations
        .filter((record) => record.type === "attributes")
        .map(({ sequence: _sequence, type: _type, ...record }) => record);
      const characterDataMutations = observed.observation.mutations
        .filter((record) => record.type === "characterData")
        .map(({ sequence: _sequence, type: _type, ...record }) => record);
      const expectedCharacterDataChangesByRow: Record<string, number> = {};
      for (const [key, count] of Object.entries(
        observed.end.expectedCharacterDataChanges,
      )) {
        const changes =
          count - (began.start.expectedCharacterDataChanges[key] ?? 0);
        if (changes !== 0) expectedCharacterDataChangesByRow[key] = changes;
      }
      const characterDataChangesByRow: Record<string, number> = {};
      for (const record of characterDataMutations) {
        const key = record.row ?? "unknown";
        characterDataChangesByRow[key] =
          (characterDataChangesByRow[key] ?? 0) + 1;
      }
      const hasPaintedClass = (value: string | null | undefined) =>
        value?.split(/\s+/).includes("painted") ?? false;
      const paletteStateChanges = attributeMutations.filter(
        (record) =>
          record.tag === "MAIN" &&
          record.name === "class" &&
          hasPaintedClass(record.oldValue) !== hasPaintedClass(record.value),
      ).length;
      const paletteInstalls =
        observed.end.paletteInstalls - began.start.paletteInstalls;
      return {
        start: began.start,
        end: observed.end,
        presentationSamples,
        added: observed.observation.added,
        characterDataChanges: observed.observation.characterDataChanges,
        characterDataObserved: observed.observation.characterDataObserved,
        characterDataMutations,
        expectedCharacterDataChangesByRow,
        characterDataChangesByRow,
        attributes: attributeMutations.length,
        attributeMutations,
        paletteInstalls,
        paletteStateChanges,
        unexpectedAttributes: attributeMutations.length - paletteStateChanges,
        retained: observed.observation.retained,
        mutationsComplete: observed.observation.mutationsComplete,
        view: observed.observation.view,
      };
    };
    const enginesBefore = await engines();
    const observed = await observePaint(350);
    const enginesAfter = await engines();
    expect(observed.presentationSamples.length).toBeGreaterThan(1);
    expect(observed.presentationSamples.every(Boolean)).toBe(true);
    expect(enginesBefore.drawn["wheel~webkit"]).toEqual(expect.any(Number));
    expect(enginesBefore.feeds).toBe(0);
    expect(enginesAfter).toEqual(enginesBefore);
    const configFile = dirs.fileOf(session, SESSION_FILES.config);
    const speed = () =>
      picksOf(
        readSessionConfig(
          fs.existsSync(configFile)
            ? fs.readFileSync(configFile, "utf8")
            : null,
        ),
      ).get("webSpeed");
    const stack = () =>
      picksOf(readSessionConfig(fs.readFileSync(configFile, "utf8"))).get(
        "effect",
      );
    const recordVisibleFrames = async (file: string) => {
      if (!trace) return;
      const capture = spawn(
        path.join(root, "bin/cc-candybar-window"),
        [
          "capture",
          String(windowInfo.number),
          ...(windowInfo.screenNumber > 0
            ? [String(windowInfo.screenNumber)]
            : []),
        ],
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
      let capturePid: number | undefined;
      const input = createInterface({ input: capture.stdout });
      input.on("line", (line) => {
        const event = JSON.parse(line);
        lines.push(line);
        if (typeof event.colorHash === "number") hashes.add(event.colorHash);
        if (event.kind === "captureStarted") capturePid = Number(event.pid);
        if (event.kind === "captureUnavailable") failure = String(event.reason);
      });
      capture.stderr.on("data", (chunk) => (failure += chunk));
      try {
        await eventually(
          () => {
            if (failure || capture.exitCode !== null)
              throw new Error("compositor trace: " + failure);
            return capturePid !== undefined;
          },
          () => `native display capture to start for ${file}`,
        );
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
        const target = path.join(trace, file);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, lines.join("\n") + "\n");
      }
    };
    await recordVisibleFrames("visible.jsonl");
    let pixelError: number | null = null;
    if (await panelCanPresent()) {
      // This live wheel comparison needs two more renderer samples. Synthetic
      // glyph parity ran above; the native owner controls panel presentation.
      await show(
        "const samples=opener.wheelStats.samples;const deadline=Date.now()+1500;while(opener.wheelStats.samples<samples+2&&Date.now()<deadline)await new Promise(resolve=>window.setTimeout(resolve,16));if(opener.wheelStats.samples<samples+2)throw Error('two local samples did not arrive before freezing the paint');opener.wheelFreeze.active=true;return true",
      );
      try {
        await probe(marker, "", "painted");
        const observedRows = await probe(
          marker,
          `window.wheelReference=opener.CandybarGlyphFixture.reference(document.querySelector("main"),opener.wheelFreeze.rows);return window.wheelReference.observed`,
          "child",
        );
        pixelError = (await probe(marker, "", "reference")) as number;
        if (trace) {
          fs.writeFileSync(
            path.join(trace, "wheel-reference.json"),
            JSON.stringify({ meanRgbError: pixelError, rows: observedRows }),
          );
          for (const name of ["painted", "reference"])
            fs.copyFileSync(
              path.join(assets, name + ".png"),
              path.join(trace, name + ".png"),
            );
        }
        expect(pixelError).toBeLessThan(0.01);
      } finally {
        await show(
          "window.wheelReference?.close();opener.wheelFreeze.active=false;return true",
        );
      }
    }
    const observedSamples = observed.end.samples - observed.start.samples;
    const changedSamples = observed.end.changed - observed.start.changed;
    const observationVisibility = await childVisibility();
    if (observationVisibility === "hidden") {
      // A related WebKit child can be hidden while its native panel remains on
      // screen. Its timer must keep local paints alive because RAF is paused.
      expect(observedSamples).toBeGreaterThan(2);
      expect(
        observed.end.samplesInHiddenDocument -
          observed.start.samplesInHiddenDocument,
      ).toBeGreaterThan(0);
      expect(
        observed.end.rafRequestsInHiddenDocument -
          observed.start.rafRequestsInHiddenDocument,
      ).toBe(0);
      expect(
        observed.end.rafCallbacksInHiddenDocument -
          observed.start.rafCallbacksInHiddenDocument,
      ).toBe(0);
    } else {
      expect(observedSamples).toBeGreaterThan(2);
      expect(changedSamples).toBeGreaterThan(0);
    }
    if (observed.unexpectedAttributes !== 0) {
      throw new Error(
        `Unclassified wheel paint attribute mutations: ${JSON.stringify(observed.attributeMutations)}`,
      );
    }
    expect(observed).toMatchObject({
      added: 0,
      characterDataObserved: true,
      unexpectedAttributes: 0,
      mutationsComplete: true,
      retained: true,
    });
    expect(observed.characterDataChangesByRow).toEqual(
      observed.expectedCharacterDataChangesByRow,
    );
    expect(observed.paletteInstalls).toBeLessThanOrEqual(1);
    expect(observed.paletteStateChanges).toBe(2 * observed.paletteInstalls);
    // Repeated colors and text-only ticks reuse both images. The probe
    // compares sampled colors independently of the actual canvas writes.
    const wheelPaletteWrites =
      observed.end.paletteWrites - observed.start.paletteWrites;
    const expectedWheelPaletteWrites =
      2 * (changedSamples + observed.paletteInstalls);
    expect(wheelPaletteWrites).toBe(expectedWheelPaletteWrites);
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
    await eventually(
      () => speed() === "10x",
      () => "the host to persist the single 5x to 10x step",
    );
    const afterSpeed = ((await stats()) as WheelStats).samples;
    if (await panelCanPresent()) {
      await eventually(
        async () => ((await stats()) as WheelStats).samples > afterSpeed + 2,
        () => "the moving wheel after the speed change",
      );
    }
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
    await eventually(
      () => stack() === ordered.join("+"),
      () => "the persisted seven-loop stack in authored order",
    );
    await click("✨ effect");
    const stackStart = ((await stats()) as WheelStats).samples;
    await eventually(
      async () => {
        return (
          (await show("return !!document.querySelector('main.painted')")) ===
            true && ((await stats()) as WheelStats).samples >= stackStart + 3
        );
      },
      () => "the local spinner and seven painted loops",
    );
    const stackHost = await engines();
    const all = await observePaint(350);
    expect(await engines()).toEqual(stackHost);
    // [LAW:one-source-of-truth] Same classification as the first observation:
    // a palette reinstall toggles `painted` twice; anything else is a defect.
    if (all.unexpectedAttributes !== 0) {
      throw new Error(
        `Unclassified all-loops paint attribute mutations: ${JSON.stringify(all.attributeMutations)}`,
      );
    }
    expect(all).toMatchObject({
      added: 0,
      characterDataObserved: true,
      unexpectedAttributes: 0,
      retained: true,
    });
    expect(all.paletteInstalls).toBeLessThanOrEqual(1);
    expect(all.paletteStateChanges).toBe(2 * all.paletteInstalls);
    expect(all.characterDataChangesByRow).toEqual(
      all.expectedCharacterDataChangesByRow,
    );
    const allVisibility = await childVisibility();
    expect(all.presentationSamples.length).toBeGreaterThan(1);
    expect(all.presentationSamples.every(Boolean)).toBe(true);
    const allSamples = all.end.samples - all.start.samples;
    const allPaletteWrites = all.end.paletteWrites - all.start.paletteWrites;
    const changedPalettes = all.end.changed - all.start.changed;
    if (allVisibility === "hidden") {
      expect(allSamples).toBeGreaterThan(2);
      expect(
        all.end.samplesInHiddenDocument - all.start.samplesInHiddenDocument,
      ).toBeGreaterThan(0);
      expect(
        all.end.rafRequestsInHiddenDocument -
          all.start.rafRequestsInHiddenDocument,
      ).toBe(0);
      expect(
        all.end.rafCallbacksInHiddenDocument -
          all.start.rafCallbacksInHiddenDocument,
      ).toBe(0);
      expect(allPaletteWrites).toBe(2 * changedPalettes);
    } else {
      expect(allSamples).toBeGreaterThan(2);
      expect(changedPalettes).toBeGreaterThan(0);
      expect(allPaletteWrites).toBe(2 * changedPalettes);
    }
    expect(all.end.views - all.start.views).toBe(0);
    expect(all.end.frames - all.start.frames).toBe(0);
    expect(all.end.frameBytes - all.start.frameBytes).toBe(0);
    await measure(ordered.join("+"), "10x");
    await recordVisibleFrames("stack-visible.jsonl");
    tty("split-window", "-d", "-h", "-l", "62", "-t", pane, "sleep 900");
    terminal.paintFooter(12);
    const columns = Number(
      tty("display-message", "-p", "-t", pane, "#{pane_width}"),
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
    const samplesBeforeHidden = ((await stats()) as WheelStats).samples;
    // [LAW:no-ambient-temporal-coupling] The host owns this interval because hidden WebKit documents stop animation scheduling.
    await new Promise((resolve) => setTimeout(resolve, 180));
    const hidden =
      ((await stats()) as WheelStats).samples - samplesBeforeHidden;
    expect(hidden).toBe(0);
    tty("select-window", "-t", pane);
    await eventually(
      async () =>
        ((await probe(marker, "", "geometry")) as { visible: boolean }).visible,
      () => "the uncovered WebKit window",
    );
    const resumed = ((await stats()) as WheelStats).samples;
    await expectSamplesAfter(resumed, 2, "wheel paint after resuming");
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
    await expectSamplesAfter(
      beforeRecovery,
      3,
      "local paints in the replacement window",
    );
    await probe(marker, "", {
      dx: 0,
      dy: 0,
      columns: 146,
      rows: 36,
      state: "covered",
    });
    // A statusline nobody can see is no place for a panel: native orders it
    // out, and its page does no display work until it returns.
    await eventually(
      async () =>
        !((await probe(marker, "", "geometry")) as { visible: boolean })
          .visible &&
        ((await stats()) as WheelStats).panelState === "hidden",
      () => "the native owner orders a fully covered panel out",
    );
    // An ordered-out panel paints nothing when the terminal's cells change.
    // Once native asks it to return, and before it answers, it reads its view
    // again and paints it at the new size. Native still holds this one out,
    // so it goes back to hidden after each ask. One synchronous script, so no
    // input can arrive between the steps.
    const refit = await show(`
      const source = opener.testAttachments.get(${JSON.stringify(marker)});
      const tally = () => ({...opener.wheelStats});
      const state = (state, reason) =>
        opener.receiveWindow({...source, kind:"panelState", state, reason});
      const returning = () => state("covered", "Panel is returning");
      const hidden = () => state("hidden", "Claude's statusline is covered by another window");
      const resized = tally().paletteInstalls;
      opener.receiveWindow({...source, kind:"panelMetrics", metrics:{height:17, width:8}});
      const away = tally().paletteInstalls - resized;
      // The first ask settles the input that reached the page while away.
      returning();
      hidden();
      // Then an hour passes with no input, so only time moves the view on.
      const before = tally();
      const clock = opener.performance, real = clock.now.bind(clock);
      Object.defineProperty(clock, "now", {configurable: true, value: () => real() + 3600000});
      try {
        returning();
      } finally {
        delete clock.now;
      }
      const after = tally();
      const painted = document.querySelector("main").classList.contains("painted");
      hidden();
      return {away, reread: after.views - before.views,
        installs: after.paletteInstalls - before.paletteInstalls, painted};`);
    expect(refit).toEqual({ away: 0, reread: 1, installs: 1, painted: true });
    const { views, samples, notices } = (await stats()) as WheelStats;
    await frameRequest(daemon.sockPath, {
      ...body,
      client: { kind: "node", bundle, source: null },
    });
    await eventually(
      async () => ((await stats()) as WheelStats).notices > notices,
      () => "the statusline change to reach the covered panel",
    );
    // A task posted now runs after the refresh the change owed.
    await show(
      "await new Promise(done=>{const c=new MessageChannel();c.port1.onmessage=done;c.port2.postMessage(0)});return true",
    );
    expect(await stats()).toMatchObject({ panelState: "hidden", views, samples });
    await probe(marker, "", {
      dx: 0,
      dy: 0,
      columns: 146,
      rows: 36,
      state: "visible",
    });
    await eventually(
      async () => {
        const geometry = (await probe(marker, "", "geometry")) as {
          visible: boolean;
          covered: boolean;
        };
        return geometry.visible && !geometry.covered;
      },
      () => "the panel becomes presentable after uncovering",
    );
    // It returned with the change it missed, drawn before it was shown.
    expect(((await stats()) as WheelStats).views).toBeGreaterThan(views);
    const samplesAfterUncover = ((await stats()) as WheelStats).samples;
    await expectSamplesAfter(
      samplesAfterUncover,
      2,
      "local paints resume after uncovering",
    );
    completed = true;
  },
  process.env.CANDYBAR_WINDOW_METRICS_DIR ? 340000 : 120000,
);

interface WheelStats {
  readonly views: number;
  readonly notices: number;
  readonly samples: number;
  paletteWrites: number;
  readonly paletteInstalls: number;
  readonly expectedCharacterDataChanges: Readonly<Record<string, number>>;
  readonly changed: number;
  readonly activations: number;
  readonly frames: number;
  readonly frameBytes: number;
  readonly samplesInHiddenDocument: number;
  readonly rafRequestsInHiddenDocument: number;
  readonly rafCallbacksInHiddenDocument: number;
  readonly panelState: string | null;
}
