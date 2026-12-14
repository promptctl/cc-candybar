import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { hostOf } from "../../scripts/lib/host";
import { systemTimekeeper } from "../../scripts/lib/system-clock";
import { SAMPLE_REGION } from "../../scripts/lib/draw-fixtures/sample-region.js";
import { NO_DISPLAY_ISSUES } from "../../scripts/lib/draw-fixtures/displays";
import { daemonFactsOf } from "../../scripts/lib/draw-fixtures/daemon-facts";
import { globalsFor } from "../../scripts/lib/draw-fixtures/selection";
import { DEFAULT_DSL_CONFIG } from "../../src/config/default-dsl-config";
import { EMPTY_HISTORY_DEPTH } from "../../src/renderer/settings-history";
import { NO_CONFIG_FILE } from "../helpers/config-file-facts";
import {
  checkRenderRequest,
  type EnvironmentLookup,
} from "../../src/daemon/render-checkpoint";
import { PROTOCOL_VERSION } from "../../src/daemon/foundations/protocol";
import { keyedEnvironment } from "../../src/daemon/foundations/session-env";
import { SessionUsageStore } from "../../src/daemon/cache/session-usage-store";
import { ANTIGRAVITY_AGENT_DEF, antigravityTodayTarget } from "../../src/agents/antigravity";
import { ANTIGRAVITY_PROMPT_DRIVER } from "../../src/agents/antigravity";
import { CacheExpiryProvider } from "../../src/segments/cache";
import { RefreshLedger } from "../../src/utils/refresh-ledger";
import { References } from "../../src/utils/references";
import { settledPrices } from "../helpers/prices";
import { transcriptWindows } from "../helpers/transcript-windows";
import { eventually } from "../helpers/test-end";
import { composePayload, renderWidth } from "../../src/renderer/render-payload";
import {
  absentOwners,
  withTranscriptLanes,
  type FixtureOwners,
} from "../../scripts/lib/draw-fixtures/payload-owners";
import { assembleFacts } from "../../src/daemon/facts-assembly";
import {
  declareLanes,
  readingsOf,
  type PayloadInputs,
} from "../../src/daemon/readings";
import { instantOf } from "../../src/utils/instant";
import { ABSENT } from "../../src/utils/outcome";
import { productionClaudeInputEdge } from "../../src/claude-input/edge";
import { parseSlashLine } from "../../src/claude-input/slash-line";
import { typeInPane } from "../../src/claude-input/typing";
import { fixtureFakeLauncher } from "../helpers/scripted-launcher";
import { heldClock } from "../helpers/held-clock";
import { OWNER_CONTEXT } from "../../src/proc/launcher";
import { exits } from "../../src/proc/spawner-fake";
import { tmuxCall } from "../helpers/tmux-guard";
import { SessionState } from "../../src/renderer/session-state";
import {
  actsOf,
  clickUrl,
  hearRender,
  testVerbContext,
} from "../helpers/click";
import { VERB_SLASH, effectsUrl } from "../../src/click/wire";
import { install, runInstall } from "../../src/install/index";
import { recordIfInstall, recordingMessage } from "../../src/install/record";
import type { RecordWorld } from "../../src/install/world";
import { readHostBundle } from "../../src/daemon/host-bundle";
import { printedBundle } from "../../src/cli-flags";
import { shellWord } from "../../src/shell-word";
import { packagedRuntime } from "../helpers/packaged-runtime";
import { installerProbe, stagedClientOutput } from "../helpers/installer-probe";
import { PACKAGE_VERSION } from "../../src/version";
import type { LaunchOpts, LaunchResult } from "../../src/proc/launcher";
import type { TmuxHint } from "../../src/tmux-hint";
import { worldOf } from "../helpers/host";
import { parseAndValidate } from "../../scripts/lib/draw-fixtures/parse-and-validate";
import { listResolvablePaletteNames } from "../../src/themes/policy";
import { EMPTY_ENV_HINTS } from "../../scripts/lib/draw-fixtures/view-facts";

import { ANTIGRAVITY_TRANSCRIPT_FORMAT } from "../../src/agents/antigravity-transcript";
const stubStats = () => ({ firstSightOfUnknownHookField: () => true });

const roots: string[] = [];
afterAll(() => {
  for (const r of roots) fs.rmSync(r, { recursive: true, force: true });
});

function mkRoot(prefix: string): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  roots.push(dir);
  return dir;
}

const silentLog = () => {};
const CONV_ID = "3a0378a0-5abd-4b14-aefd-1bfdd0b08cd9";
const ALLOWED_PALETTES = new Set(listResolvablePaletteNames());

function envLookupFor(home: string): EnvironmentLookup {
  return {
    accountHome: () => home,
    reportedFor: () => null,
  };
}

describe("Antigravity CLI checkpoint, transcript resolution, and today scan", () => {
  test("checkRenderRequest synthesizes startup session ID and resolves sibling transcript path", () => {
    const root = mkRoot("agy-ckpt-");
    const cliDir = path.join(root, ".gemini", "antigravity-cli");
    const realTranscript = path.join(
      cliDir,
      "brain",
      CONV_ID,
      ".system_generated",
      "logs",
      "transcript.jsonl",
    );
    fs.mkdirSync(path.dirname(realTranscript), { recursive: true });
    fs.writeFileSync(realTranscript, "");

    const env = keyedEnvironment({ HOME: root });
    const stats = stubStats();
    const lookup = envLookupFor(root);

    // 1. Pre-conversation startup tick: session_id="" and model=null
    const startupResult = checkRenderRequest(
      {
        v: PROTOCOL_VERSION,
        kind: "render",
        hookData: {
          product: "antigravity",
          version: "1.5.29",
          session_id: "",
          conversation_id: "",
          transcript_path: "",
          cwd: root,
          workspace: { current_dir: root, project_dir: root },
          model: null,
          context_window: {
            context_window_size: 0,
            used_percentage: 0,
            remaining_percentage: 100,
          },
          exceeds_200k_tokens: null,
          terminal_width: 140,
          email: "alice@example.com",
        } as never,
        args: [],
        cwd: root,
        parentPid: 54321,
        env: env.env,
        envKey: env.envKey,
      },
      stats,
      silentLog,
      lookup,
    );
    expect("ok" in startupResult && startupResult.ok).toBe(true);
    if (!("ok" in startupResult) || !startupResult.ok)
      throw new Error("expected ok");
    // Before any conversation the session is the process that sent the tick.
    expect(startupResult.req.sighting.sessionId).toBe(
      "antigravity-pending-54321",
    );
    expect(startupResult.req.sighting.conversation).toBe("pending");
    expect(startupResult.req.sighting.agent).toBe("antigravity");
    expect(startupResult.req.sighting.transcript).toBeUndefined();
    expect(startupResult.req.sighting.pid).toBe(54321);
    expect(startupResult.req.sighting.fields?.email).toBeUndefined();

    // 2. Active tick reporting the sibling `.gemini/antigravity/brain/...` path
    const siblingReported = path.join(
      root,
      ".gemini",
      "antigravity",
      "brain",
      CONV_ID,
      ".system_generated",
      "logs",
      "transcript.jsonl",
    );
    const activeResult = checkRenderRequest(
      {
        v: PROTOCOL_VERSION,
        kind: "render",
        hookData: {
          product: "antigravity",
          version: "1.5.29",
          session_id: CONV_ID,
          conversation_id: CONV_ID,
          conversation_title: "Ship Antigravity",
          transcript_path: siblingReported,
          cwd: root,
          workspace: { current_dir: root, project_dir: root },
          model: {
            id: "gemini-4-neon",
            display_name: "Gemini 4 Neon",
            effort: "high",
          },
          terminal_width: 160,
          email: "alice@example.com",
        } as never,
        args: [],
        cwd: root,
        parentPid: 54321,
        env: env.env,
        envKey: env.envKey,
      },
      stats,
      silentLog,
      lookup,
    );
    expect("ok" in activeResult && activeResult.ok).toBe(true);
    if (!("ok" in activeResult) || !activeResult.ok)
      throw new Error("expected ok");
    expect(activeResult.req.sighting.transcript?.path).toBe(realTranscript);
    expect(activeResult.req.sighting.facts?.effortLevel).toBe("high");
    expect(activeResult.req.sighting.facts?.sessionName).toBe(
      "Ship Antigravity",
    );
    // With no width measured by the client, the bar is drawn to the width
    // Antigravity CLI reported, which reserves no gutter.
    expect(renderWidth({}, activeResult.req.sighting)).toBe(160);
  });

  test("SessionUsageStore scans Antigravity brain transcripts for today totals and CacheExpiryProvider draws no Gemini cache expiry", async () => {
    const root = mkRoot("agy-today-");
    const appDataDir = path.join(root, ".gemini", "antigravity-cli");
    const transcript = path.join(
      appDataDir,
      "brain",
      CONV_ID,
      ".system_generated",
      "logs",
      "transcript.jsonl",
    );
    fs.mkdirSync(path.dirname(transcript), { recursive: true });

    const nowMs = Date.now();
    const createdAt = new Date(nowMs).toISOString();
    fs.writeFileSync(
      transcript,
      [
        JSON.stringify({
          step_index: 0,
          type: "USER_INPUT",
          created_at: createdAt,
          content: "<USER_REQUEST>\nhello\n</USER_REQUEST>",
        }),
        JSON.stringify({
          step_index: 1,
          type: "PLANNER_RESPONSE",
          created_at: createdAt,
          model: "gemini-4-neon",
          input_tokens: 10_000,
          cache_read_tokens: 4_000,
          output_tokens: 500,
        }),
      ].join("\n") + "\n",
    );

    const ledger = new RefreshLedger();
    const store = new SessionUsageStore({
      windows: transcriptWindows(),
      ledger,
      timeZone: SAMPLE_REGION.timeZone,
      prices: settledPrices,
      clock: systemTimekeeper,
      host: hostOf({}, { home: root, tmp: root }),
      sweepIntervalMs: 0,
    });
    const cacheProvider = new CacheExpiryProvider(systemTimekeeper, ledger);
    const refs = new References();
    try {
      const todayLane = store.declareToday(
        refs,
        antigravityTodayTarget(appDataDir),
      );
      const expiry = await cacheProvider.refresh(
        CONV_ID,
        { path: transcript, format: ANTIGRAVITY_TRANSCRIPT_FORMAT },
        "first",
      );
      // Gemini's cache states no lifetime, so its reads draw no countdown
      // borrowed from Anthropic's.
      expect(expiry.kind).toBe("absent");
      await eventually(
        () => todayLane.current().kind === "ok",
        "Antigravity today scan finishes",
      );
      const dayReading = todayLane.current();
      expect(dayReading.kind).toBe("ok");
      if (dayReading.kind === "ok") {
        const sums = Object.values(dayReading.value.sums);
        expect(sums.length).toBeGreaterThanOrEqual(1);
        const total = sums.reduce(
          (acc, s) => ({
            input: acc.input + s.input,
            cacheRead: acc.cacheRead + s.cacheRead,
            output: acc.output + s.output,
          }),
          { input: 0, cacheRead: 0, output: 0 },
        );
        expect(total).toEqual({
          input: 10_000,
          cacheRead: 4_000,
          output: 500,
        });
      }
    } finally {
      refs.close();
      store.close();
    }
  });

  test("composePayload projects Antigravity effort, session_name, and quota cleanly with absent autocompact", () => {
    const root = mkRoot("agy-payload-");
    const env = keyedEnvironment({ HOME: root });
    const hookData = {
      product: "antigravity",
      version: "1.5.29",
      session_id: CONV_ID,
      conversation_id: CONV_ID,
      conversation_title: "My Agy Task",
      transcript_path: "",
      cwd: root,
      workspace: { current_dir: root, project_dir: root },
      model: {
        id: "gemini-4-neon",
        display_name: "Gemini 4 Neon",
        effort: "high",
      },
      quota: {
        "gemini-5h": {
          remaining_fraction: 0.75,
          reset_time: "2026-12-11T18:00:00Z",
        },
      },
      terminal_width: 150,
    };
    const checked = checkRenderRequest(
      {
        v: PROTOCOL_VERSION,
        kind: "render",
        hookData: hookData as never,
        args: [],
        cwd: root,
        env: env.env,
        envKey: env.envKey,
      },
      stubStats(),
      silentLog,
      envLookupFor(root),
    );
    expect("ok" in checked && checked.ok).toBe(true);
    if (!("ok" in checked) || !checked.ok) throw new Error("expected ok");
    const { req } = checked;

    const owners = absentOwners({ kind: "ok", value: env.env });
    const deps = withTranscriptLanes({
      ...owners,
      log: silentLog,
    } satisfies FixtureOwners);
    const sections = ANTIGRAVITY_AGENT_DEF.hook.parse(hookData as unknown as Record<string, unknown>, undefined).sections;
    const inputs: PayloadInputs = {
      sighting: req.sighting,
      deps,
      cwd: req.cwd,
      hints: EMPTY_ENV_HINTS,
    };
    const refs = new References();
    try {
      const declared = declareLanes(
        deps,
        refs,
        {
          sighting: req.sighting,
          hints: req.hints,
          cwd: req.cwd,
          environment: { kind: "ok", value: env.env },
        },
        { plugins: new Map(), runs: new Map(), env: [], unknown: [] },
      );
      const readings = readingsOf(inputs, declared.lanes);
      expect(readings.lanes.autoCompact).toEqual(ABSENT);

      const at = instantOf(new Date(1_700_000_000_000));
      const facts = assembleFacts(
        undefined,
        req.sighting.sessionId,
        readings,
        daemonFactsOf(),
        at,
        NO_DISPLAY_ISSUES,
      );
      const payload = composePayload(
        facts,
        {
          sighting: req.sighting,
          sections,
          hints: req.hints,
          home: root,
        },
        {
          sources: [],
          effective: globalsFor(DEFAULT_DSL_CONFIG),
          configFacts: NO_CONFIG_FILE,
          history: EMPTY_HISTORY_DEPTH,
          back: 0,
        },
      );
      const view = payload as Record<string, unknown>;
      expect(view.effort).toEqual({ level: "high" });
      expect(view.session_name).toBe("My Agy Task");
      expect(payload.autocompact).toBeUndefined();
      expect(payload.block).toBeDefined();
    } finally {
      refs.close();
    }
  });
});

describe("Antigravity CLI slash typing & verb guards", () => {
  const HINT: TmuxHint = {
    socket: "/tmp/tmux-test/default",
    pane: "%42",
    server: 1,
    truecolor: null,
  };
  const RULE = "─".repeat(50);
  const ESC = String.fromCharCode(0x1b);

  test("productionClaudeInputEdge uses -e capture, accepts colored placeholder, refuses draft without C-s, and pastes without C-s", async () => {
    const clock = heldClock(new Date(1_000_000));
    const programs = fixtureFakeLauncher(clock, {});
    const placeholder = `${ESC}[38;2;255;255;255m> ${ESC}[39m ${ESC}[38;2;120;120;120mAuto mode${ESC}[39m`;
    const readyScreen = ["0", "output", RULE, placeholder, RULE, "bar"].join(
      "\n",
    );
    programs.spawner.program(
      (bin, args) =>
        bin === "tmux" && tmuxCall(args).commands[0]![0] === "display",
      exits(0, readyScreen),
    );
    programs.spawner.program(
      (bin, args) =>
        bin === "tmux" && tmuxCall(args).commands[0]![0] === "load-buffer",
      exits(),
    );

    const edgeFor = (p: ReturnType<typeof fixtureFakeLauncher>) =>
      productionClaudeInputEdge({
        launch: (opts) => {
          const result = p.launcher.launch({ ...opts, ...OWNER_CONTEXT });
          clock.advance(0);
          return result;
        },
      });
    const edge = edgeFor(programs);
    const parsedLine = parseSlashLine("/model");
    expect(parsedLine.kind).toBe("line");
    if (parsedLine.kind !== "line") throw new Error("expected line");

    const typed = await typeInPane(edge)(
      HINT,
      parsedLine.line,
      ANTIGRAVITY_PROMPT_DRIVER,
    );
    expect(typed).toEqual({ kind: "typed", pane: "%42" });
    const started = programs.started();
    expect(started).toHaveLength(2);
    const readCmds = tmuxCall(started[0]!.args).commands;
    expect(readCmds[1]).toEqual(["capture-pane", "-p", "-e", "-t", "%42"]);
    const pasteCmds = tmuxCall(started[1]!.args).commands;
    // Must never send Ctrl+S stash to Antigravity CLI
    expect(pasteCmds.flat()).not.toContain("C-s");
    expect(pasteCmds.some((c) => c[0] === "paste-buffer")).toBe(true);

    // Draft screen must be refused before any keystroke is sent
    const draftPrograms = fixtureFakeLauncher(clock, {});
    const draft = `${ESC}[38;2;255;255;255m>${ESC}[39m unsent prompt text`;
    const draftScreen = ["0", "output", RULE, draft, RULE, "bar"].join("\n");
    draftPrograms.spawner.program(
      (bin, args) =>
        bin === "tmux" && tmuxCall(args).commands[0]![0] === "display",
      exits(0, draftScreen),
    );
    const draftOutcome = await typeInPane(edgeFor(draftPrograms))(
      HINT,
      parsedLine.line,
      ANTIGRAVITY_PROMPT_DRIVER,
    );
    expect(draftOutcome.kind).toBe("refused");
    expect(draftPrograms.started()).toHaveLength(1);
  });

  test("slash verb refuses Antigravity tool_confirmation_pending and Vim NORMAL mode, allows Vim INSERT", async () => {
    const config = parseAndValidate(
      "<user>",
      `{ actions: { model: { slash: "/model" } }, segments: { s: { template: '{{ action "model" "m" }}' } }, root: { h: ["s"] } }`,
      ALLOWED_PALETTES,
      DEFAULT_DSL_CONFIG,
    );
    const root = mkRoot("agy-slash-verb-");
    const env = keyedEnvironment({
      HOME: root,
      TMUX: `${HINT.socket},${HINT.server},0`,
      TMUX_PANE: HINT.pane,
    });
    const lookup = envLookupFor(root);
    const stats = stubStats();

    const runClickWith = async (extra: Record<string, unknown>) => {
      const checked = checkRenderRequest(
        {
          v: PROTOCOL_VERSION,
          kind: "render",
          hookData: {
            product: "antigravity",
            session_id: CONV_ID,
            conversation_id: CONV_ID,
            transcript_path: "",
            cwd: root,
            workspace: { current_dir: root, project_dir: root },
            model: { id: "gemini-4-neon", display_name: "Gemini 4 Neon" },
            terminal_width: 140,
            ...extra,
          } as never,
          args: [],
          cwd: root,
          env: env.env,
          envKey: env.envKey,
        },
        stats,
        silentLog,
        lookup,
      );
      expect("ok" in checked && checked.ok).toBe(true);
      if (!("ok" in checked) || !checked.ok) throw new Error("expected ok");
      const sessionState = new SessionState();
      hearRender(sessionState, checked.req);
      const ctx = testVerbContext(sessionState, undefined, config);
      const url = effectsUrl([{ verb: VERB_SLASH, args: [CONV_ID, "/model"] }]);
      await clickUrl(url, ctx);
      return actsOf(ctx);
    };

    await expect(
      runClickWith({ tool_confirmation_pending: true }),
    ).rejects.toThrow(/tool confirmation/);
    await expect(runClickWith({ vim: { mode: "NORMAL" } })).rejects.toThrow(
      /Vim NORMAL mode/,
    );
    expect(await runClickWith({ vim: { mode: "INSERT" } })).toContainEqual(
      expect.objectContaining({ kind: "type-slash", line: "/model" }),
    );
  });
});

describe("Antigravity CLI installer and host-bundle recording", () => {
  function fakeCheckout(root: string, version: string): string {
    const dir = path.join(root, `checkout-${version}`);
    const files: Record<string, string> = {
      "dist/index.mjs": `// bundle ${version}\n`,
      "dist/cc-extra/src/bun-attach.js": `// launcher ${version}\n`,
      "dist/cc-extra/bun-supervisor.cjs": `// supervisor ${version}\n`,
      "dist/attach-preload.cjs": `// preload ${version}\n`,
      "bin/cc-candybar": `#!/bin/sh\n# shim ${version}\n`,
      "bin/cc-candybar-url-handler-native": `MACHO ${version}`,
    };
    fs.mkdirSync(path.join(dir, "src"), { recursive: true });
    for (const [file, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
      fs.writeFileSync(path.join(dir, file), text);
    }
    packagedRuntime(dir, version);
    return path.join(dir, "dist", "index.mjs");
  }

  function installWorld(root: string) {
    const home = path.join(root, "home");
    fs.mkdirSync(home, { recursive: true });
    const stagedBin = path.join(
      home,
      "Library",
      "Application Support",
      "CCCandybar",
      "bin",
      "cc-candybar",
    );
    const stagedDist = path.join(
      home,
      "Library",
      "Application Support",
      "CCCandybar",
      "dist",
      "index.mjs",
    );
    const claudeUser = path.join(home, ".claude", "settings.json");
    const agySettings = path.join(
      home,
      ".gemini",
      "antigravity-cli",
      "settings.json",
    );
    const launcher: RecordWorld["launcher"] = {
      launch: async (opts: LaunchOpts): Promise<LaunchResult> => {
        const bin = path.basename(opts.bin);
        const stdout =
          bin === "sh" && opts.args?.[1] === shellWord(stagedBin)
            ? printedBundle(stagedDist)
            : stagedClientOutput(opts);
        return {
          ok: true,
          stdout,
          stderr: "",
          exitCode: 0,
        };
      },
    };
    const world: RecordWorld = {
      host: hostOf(
        { XDG_STATE_HOME: path.join(root, "state") },
        { home, tmp: root },
      ),
      launcher,
      probe: installerProbe(),
      claudeSettings: {
        managedDir: path.join(root, "managed"),
        userFile: claudeUser,
      },
      antigravitySettings: agySettings,
    };
    return { home, stagedBin, stagedDist, claudeUser, agySettings, world };
  }

  test("default install auto-configures Antigravity when ~/.gemini/antigravity-cli exists and upgrades deprecated boolean statusLine", async () => {
    const root = mkRoot("agy-install-both-");
    const { stagedBin, claudeUser, agySettings, world } = installWorld(root);
    fs.mkdirSync(path.dirname(agySettings), { recursive: true });
    fs.writeFileSync(
      agySettings,
      JSON.stringify({ theme: "dark", statusLine: true }, null, 2) + "\n",
    );

    const out = jest.spyOn(process.stdout, "write").mockReturnValue(true);
    try {
      const recordings = await install(
        [],
        fakeCheckout(root, "v1"),
        world,
        "darwin",
      );
      // Both statuslines are asked, and both run the staged client.
      expect(
        recordings.map(({ target, recording }) => [target.agent.id, recording.kind]),
      ).toEqual([
        ["claude-code", "recorded"],
        ["antigravity", "recorded"],
      ]);
    } finally {
      out.mockRestore();
    }

    expect(JSON.parse(fs.readFileSync(claudeUser, "utf8")).statusLine).toEqual({
      type: "command",
      command: shellWord(stagedBin),
    });
    expect(JSON.parse(fs.readFileSync(agySettings, "utf8"))).toEqual({
      theme: "dark",
      statusLine: { type: "command", command: shellWord(stagedBin) },
    });
  });

  test("install --antigravity configures only Antigravity CLI, leaves Claude Code untouched, and records host bundle", async () => {
    const root = mkRoot("agy-install-only-");
    const { stagedBin, stagedDist, claudeUser, agySettings, world } =
      installWorld(root);

    const printed: string[] = [];
    const out = jest
      .spyOn(process.stdout, "write")
      .mockImplementation((chunk) => {
        printed.push(String(chunk));
        return true;
      });
    const fetchSpy = jest
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(Response.json({ latest: PACKAGE_VERSION }));
    try {
      const code = await runInstall(
        ["--antigravity"],
        fakeCheckout(root, "v1"),
        { ...world, clock: systemTimekeeper },
        "darwin",
      );
      expect(code).toBe(0);
    } finally {
      fetchSpy.mockRestore();
      out.mockRestore();
    }

    expect(fs.existsSync(claudeUser)).toBe(false);
    expect(JSON.parse(fs.readFileSync(agySettings, "utf8")).statusLine).toEqual(
      { type: "command", command: shellWord(stagedBin) },
    );
    expect(readHostBundle(world.host)).toEqual({
      kind: "ok",
      value: stagedDist,
    });
    expect(printed.join("")).toContain("Antigravity CLI is configured to use");
    expect(printed.join("")).toContain("Antigravity settings");
  });

  test("a deploy where Claude Code and Antigravity CLI run different installations records the first and reports the other", async () => {
    const root = mkRoot("agy-record-two-");
    const home = path.join(root, "home");
    fs.mkdirSync(home, { recursive: true });
    // A checkout whose client names its own bundle.
    const checkout = (name: string) => {
      const dist = path.join(root, name, "dist");
      fs.mkdirSync(dist, { recursive: true });
      const bundle = path.join(dist, "index.mjs");
      fs.writeFileSync(bundle, "");
      const bin = path.join(root, name, "bin");
      fs.mkdirSync(bin, { recursive: true });
      const client = path.join(bin, "cc-candybar");
      fs.writeFileSync(
        client,
        `#!/bin/sh\n[ -n "$CC_CANDYBAR_PRINT_BUNDLE" ] && printf %s '${printedBundle(bundle)}'\n`,
        { mode: 0o755 },
      );
      return { bundle: fs.realpathSync(bundle), client };
    };
    const ours = checkout("ours");
    const other = checkout("other");
    const claudeUser = path.join(home, ".claude", "settings.json");
    const agySettings = path.join(home, ".gemini", "antigravity-cli", "settings.json");
    for (const [file, client] of [
      [claudeUser, ours.client],
      [agySettings, other.client],
    ] as const) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(
        file,
        JSON.stringify({ statusLine: { type: "command", command: shellWord(client) } }),
      );
    }
    const host = hostOf({ ...process.env, XDG_STATE_HOME: root }, { home, tmp: root });
    const world: RecordWorld = {
      ...worldOf(host),
      claudeSettings: { userFile: claudeUser, managedDir: path.join(root, "managed") },
      antigravitySettings: agySettings,
    };

    const out = jest.spyOn(process.stdout, "write").mockReturnValue(true);
    try {
      const outcome = await recordIfInstall(ours.bundle, world);
      expect(outcome.map(({ recording }) => recording)).toMatchObject([
        { kind: "recorded", bundle: ours.bundle },
        { kind: "runs-another", runs: other.bundle },
      ]);
      expect(readHostBundle(host)).toEqual({ kind: "ok", value: ours.bundle });
      expect(recordingMessage(outcome)).toContain(
        `Antigravity CLI uses a separate installation.\n  Runtime   ${other.bundle}\n`,
      );
    } finally {
      out.mockRestore();
    }
  });

  test("a deploy asks every agent's statusline: Claude Code with none, Antigravity CLI's records the bundle", async () => {
    const root = mkRoot("agy-record-");
    const home = path.join(root, "home");
    fs.mkdirSync(home, { recursive: true });
    const distDir = path.join(root, "checkout", "dist");
    fs.mkdirSync(distDir, { recursive: true });
    const bundle = path.join(distDir, "index.mjs");
    fs.writeFileSync(bundle, "");

    const binDir = path.join(root, "checkout", "bin");
    fs.mkdirSync(binDir, { recursive: true });
    const client = path.join(binDir, "cc-candybar");
    fs.writeFileSync(
      client,
      `#!/bin/sh\n[ -n "$CC_CANDYBAR_PRINT_BUNDLE" ] && printf %s '${printedBundle(bundle)}'\n`,
      { mode: 0o755 },
    );

    const agySettings = path.join(
      home,
      ".gemini",
      "antigravity-cli",
      "settings.json",
    );
    fs.mkdirSync(path.dirname(agySettings), { recursive: true });
    fs.writeFileSync(
      agySettings,
      JSON.stringify({
        statusLine: { type: "command", command: shellWord(client) },
      }),
    );

    const host = hostOf(
      { ...process.env, XDG_STATE_HOME: root },
      { home, tmp: root },
    );
    const world: RecordWorld = {
      ...worldOf(host),
      claudeSettings: {
        userFile: path.join(home, ".claude", "settings.json"),
        managedDir: path.join(root, "managed"),
      },
      antigravitySettings: agySettings,
    };

    const out = jest.spyOn(process.stdout, "write").mockReturnValue(true);
    try {
      const outcome = await recordIfInstall(bundle, world);
      expect(outcome.map(({ recording }) => recording.kind)).toEqual([
        "no-statusline",
        "recorded",
      ]);
      expect(readHostBundle(host)).toEqual({ kind: "ok", value: bundle });
      expect(recordingMessage(outcome)).toBe(
        `No Claude Code statusline is configured in ${world.claudeSettings.userFile} or ${world.claudeSettings.managedDir}.\n` +
          `Antigravity CLI is configured to use ${bundle}\n  Antigravity settings  ${agySettings}\n`,
      );
    } finally {
      out.mockRestore();
    }
  });
});
