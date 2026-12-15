// [LAW:verifiable-goals] brandon-context-ceiling-xta.e3p: the `autocompact`
// segment and its controls, driven through the real loader, the real spine
// (registerDslConfig + drawDsl) and the real slash verb, with a fake Claude
// input edge standing in for the tmux pane. Each render's payload comes from
// the daemon's own projection (projectAutoCompact) of a settings read, so the
// cell is tested against what the daemon sends. Typing into a real pane is
// test/integration/claude-input.test.ts's; the lane itself is
// test/integration/render-payload-outcomes.test.ts's.

import { withoutCheckout } from "../helpers/working-directory";
import { SAMPLE_REGION } from "../../scripts/lib/draw-fixtures/sample-region.js";
import { drawPayload } from "../../scripts/lib/draw-fixtures/draw-payload";
import { unscriptedRuns } from "../../scripts/lib/draw-fixtures/fake-launcher";
import { textOf } from "../../src/render/frame";
import { linkUrls } from "../helpers/frame";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseAndValidate } from "../../scripts/lib/draw-fixtures/parse-and-validate";
import { VariableStore } from "../../src/var-system/store";
import { SourceRegistry } from "../../src/var-system/sources";
import { registerDslConfig } from "../../src/dsl/render";
import { SessionState } from "../../src/renderer/session-state";
import { listResolvablePaletteNames } from "../../src/themes/policy";
import { DEFAULT_DSL_CONFIG } from "../../src/config/default-dsl-config";
import {
  testVerbContext,
  effectsOf,
  clickActing,
  hearRender,
  heardRequest,
} from "../helpers/click";
import { VERB_SLASH } from "../../src/click/wire";
import type { ClaudeInputEdge } from "../../src/claude-input/typing";
import {
  AUTOCOMPACT_WINDOWS,
  autoCompactControls,
  type AutoCompactWindow,
} from "../../src/segments/autocompact";
import { readAutoCompactWindow } from "../../src/daemon/cache/autocompact";
import { projectAutoCompact } from "../../src/renderer/render-payload";
import { ABSENT, failed, ok, type Outcome } from "../../src/utils/outcome";
import { instantOf } from "../../src/utils/instant";
import { systemTimekeeper } from "../../scripts/lib/system-clock";
import { sessionIdOf } from "../../src/daemon/foundations/session-id";
const S1 = sessionIdOf("s1");

const ALLOWED = new Set(listResolvablePaletteNames());
const OPTS = {
  endcaps: "powerline" as const,
  colorCompatibility: "truecolor" as const,
  wrap: true,
  padding: 0,
  width: Number.POSITIVE_INFINITY,
};
const HINT = {
  socket: "/tmp/tmux.sock",
  pane: "%7",
  server: 1,
  truecolor: null,
};

function runtime(read: Outcome<AutoCompactWindow>, contextWindow = 1_000_000) {
  const autocompact = projectAutoCompact(read, contextWindow);
  const config = parseAndValidate(
    "<user>",
    `{ globals: {}, root: { h: ['autocompact'] } }`,
    ALLOWED,
    DEFAULT_DSL_CONFIG,
  );
  const sessionState = new SessionState();
  hearRender(sessionState, heardRequest(S1, "/tmp/proj", { tmux: HINT }));
  const store = new VariableStore(systemTimekeeper);
  const registry = new SourceRegistry({ store, region: SAMPLE_REGION, defaultEmptyValue: "", sessionState });
  const compiled = registerDslConfig(config, registry, withoutCheckout("/tmp/proj"));
  const payload = {
    session_id: "s1",
    // The session is in a pane (RenderPayload.tmux), so the controls are drawn;
    // test/integration/slash-gate.test.ts holds what a session outside tmux sees.
    tmux: { pane: HINT.pane },
    context: { totalTokens: 1, contextLeft: 99 },
    ...(autocompact !== undefined && { autocompact }),
  };
  const raw = drawPayload(
    config,
    compiled,
    store,
    registry,
    payload,
    instantOf(new Date()),
    OPTS,
  ).frame;
  const typed: string[] = [];
  const claudeInput: ClaudeInputEdge = {
    read: async () => ({
      kind: "screen",
      snapshot: {
        inMode: false,
        screen: ["─".repeat(30), "❯ ", "─".repeat(30)],
        styledScreen: ["─".repeat(30), "❯ ", "─".repeat(30)],
      },
    }),
    type: async (_hint, line) => {
      typed.push(line);
      return { kind: "typed" };
    },
  };
  const ctx = testVerbContext(sessionState, undefined, config);
  const host = { claudeInput };
  const urls = linkUrls(raw).filter((u) =>
    effectsOf(u).some((e) => e.verb === VERB_SLASH),
  );
  // What each control types, in the order the cell draws them.
  const lines = urls.map((u) => effectsOf(u)[0]!.args[1]);
  return { text: textOf(raw), urls, lines, ctx, typed, host };
}

describe("the autocompact segment", () => {
  test("not read: no cell", async () => {
    expect(runtime(ABSENT).text).not.toContain("⇲");
  });

  test("auto on a 1M model: steps down from the window, nothing above it, no ↺", async () => {
    const rt = runtime(ok("auto"));
    expect(rt.text).toContain("⇲ auto −");
    expect(rt.text).not.toContain("+");
    expect(rt.lines).toEqual(["/autocompact 900000"]);
  });

  test("auto on a 200K model: steps down to 100K only", async () => {
    const rt = runtime(ok("auto"), 200_000);
    expect(rt.lines).toEqual(["/autocompact 100000"]);
  });

  test("a set window: −, + and ↺ type the neighbouring windows and auto", async () => {
    const rt = runtime(ok(400_000));
    expect(rt.text).toContain("⇲ 400.0K − + ↺");
    expect(rt.lines).toEqual([
      "/autocompact 300000",
      "/autocompact 500000",
      "/autocompact auto",
    ]);
  });

  test("a window typed off the 100K grid steps onto it, both ways", async () => {
    expect(runtime(ok(450_000)).lines).toEqual([
      "/autocompact 400000",
      "/autocompact 500000",
      "/autocompact auto",
    ]);
  });

  test("the ends of the range: no − at 100K, no + at the model's window", async () => {
    expect(runtime(ok(100_000)).lines).toEqual([
      "/autocompact 200000",
      "/autocompact auto",
    ]);
    expect(runtime(ok(200_000), 200_000).lines).toEqual([
      "/autocompact 100000",
      "/autocompact auto",
    ]);
  });

  // Claude Code caps a window above the model's context window to it, and the
  // setting is user-global, so a 1M model's window meets a 200K model: the
  // cell shows what applies, and − steps down from there.
  test("a window above the model's context window: the cap, and − steps from it", async () => {
    const rt = runtime(ok(800_000), 200_000);
    expect(rt.text).toContain("⇲ 200.0K − ↺");
    expect(rt.lines).toEqual(["/autocompact 100000", "/autocompact auto"]);
  });

  test("an unreadable settings file is shown in the cell, with no controls", async () => {
    const rt = runtime(
      failed("cannot read /x/settings.json: not a JSON object", "read"),
    );
    expect(rt.text).toContain(
      "⇲ ⚠ cannot read /x/settings.json: not a JSON object",
    );
    expect(rt.lines).toEqual([]);
  });

  test("a click types its line into the session", async () => {
    const rt = runtime(ok(400_000));
    await clickActing(rt.urls[1]!, rt.ctx, rt.host);
    expect(rt.typed).toEqual(["/autocompact 500000"]);
  });

  test("every offered window is a declared line: auto, then 100K to 1M", async () => {
    const declared = Object.entries(DEFAULT_DSL_CONFIG.actions)
      .filter(([name]) => name.startsWith("autocompact."))
      .map(([, a]) => ("slash" in a ? a.slash : undefined));
    expect(declared).toEqual([
      "/autocompact auto",
      ...AUTOCOMPACT_WINDOWS.map((w) => `/autocompact ${w}`),
    ]);
    expect(AUTOCOMPACT_WINDOWS[0]).toBe(100_000);
    expect(AUTOCOMPACT_WINDOWS.at(-1)).toBe(1_000_000);
  });
});

describe("readAutoCompactWindow", () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "cc-candybar-autocompact-"));
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
  const settings = (text: string): string => {
    const file = path.join(dir, "settings.json");
    fs.writeFileSync(file, text);
    return file;
  };

  test("no settings file or an object without the key reads as auto", async () => {
    expect(readAutoCompactWindow(path.join(dir, "missing.json"))).toEqual(
      ok("auto"),
    );
    expect(readAutoCompactWindow(settings(`{ "model": "opus" }`))).toEqual(
      ok("auto"),
    );
  });

  test("a blank settings file reports a parse failure with the filename", () => {
    const file = settings(" \n");
    expect(readAutoCompactWindow(file)).toMatchObject({
      kind: "failed",
      failedAt: "parse",
      reason: expect.stringContaining(file),
    });
  });

  test("the window /autocompact wrote, on the grid or off it", async () => {
    expect(
      readAutoCompactWindow(settings(`{ "autoCompactWindow": 400000 }`)),
    ).toEqual(ok(400_000));
    expect(
      readAutoCompactWindow(settings(`{ "autoCompactWindow": 150000 }`)),
    ).toEqual(ok(150_000));
  });

  test("an unparseable file fails, naming the file", async () => {
    const bad = settings("{ not json");
    const r = readAutoCompactWindow(bad);
    expect(r.kind === "failed" && r.reason).toContain(`cannot read ${bad}`);
  });

  // The phase a fact carries (src/utils/outcome.ts): bytes that were never
  // read, bytes that are not a settings document, and a document whose window
  // is out of range are three different repairs, two of them parse failures.
  test("a failure says which phase failed: unread bytes, malformed text, an out-of-range window", async () => {
    const unreadable = path.join(dir, "a-directory.json");
    fs.mkdirSync(unreadable);
    expect(readAutoCompactWindow(unreadable)).toMatchObject({
      kind: "failed",
      failedAt: "read",
    });
    expect(readAutoCompactWindow(settings("{ not json"))).toMatchObject({
      kind: "failed",
      failedAt: "parse",
    });
    expect(
      readAutoCompactWindow(settings(`{ "autoCompactWindow": 99999 }`)),
    ).toMatchObject({ kind: "failed", failedAt: "parse" });
  });

  // A value /autocompact could not have written is a hand edit the bar will
  // not guess about — and one it cannot step from without naming an action
  // no config declares.
  test.each([
    ['"big"'],
    ["0"],
    ["-1"],
    ["99999"],
    ["1000001"],
    ["1500000"],
    ["150000.5"],
  ])("autoCompactWindow %s fails, naming the accepted range", (value) => {
    const r = readAutoCompactWindow(
      settings(`{ "autoCompactWindow": ${value} }`),
    );
    expect(r.kind === "failed" && r.reason).toContain(
      `autoCompactWindow is ${value}, not a window /autocompact accepts (100000–1000000 tokens)`,
    );
  });
});

describe("autoCompactControls / projectAutoCompact", () => {
  test("auto is window 0 and applies nothing the bar knows; it steps from the cap", async () => {
    expect(autoCompactControls("auto", 200_000)).toEqual({
      window: 0,
      applied: 0,
      lower: 100_000,
      higher: 0,
    });
  });

  test("an unknown context window caps at the range's top", async () => {
    expect(autoCompactControls(1_000_000, undefined)).toEqual({
      window: 1_000_000,
      applied: 1_000_000,
      lower: 900_000,
      higher: 0,
    });
  });

  test("every − and + lands on a declared window", async () => {
    for (const w of [100_000, 150_000, 450_000, 1_000_000]) {
      for (const cap of [200_000, 500_000, 1_000_000, undefined]) {
        const c = autoCompactControls(w, cap);
        for (const target of [c.lower, c.higher].filter((t) => t > 0)) {
          expect(AUTOCOMPACT_WINDOWS).toContain(target);
        }
      }
    }
  });

  test("failed carries the reason; absent drops the family", async () => {
    expect(projectAutoCompact(failed("nope", "read"), 200_000)).toEqual({
      error: "nope",
    });
    expect(projectAutoCompact(ABSENT, 200_000)).toBeUndefined();
  });
});
