// [LAW:behavior-not-structure] A session's facts document is gathered from its
// transcript alone, and the hook's instantaneous fields are the renderer's: two
// requests whose hooks differ only in cost, context window, durations and
// lines read one document, and compose two payloads that differ in exactly
// what those fields answer. Read over the real usage, context and metrics
// owners, the three whose answers the hook used to be laid into.

import { NO_DISPLAY_ISSUES } from "../../scripts/lib/draw-fixtures/displays";
import { SAMPLE_REGION } from "../../scripts/lib/draw-fixtures/sample-region.js";
import { daemonFactsOf } from "../../scripts/lib/draw-fixtures/daemon-facts";
import { heldClock } from "../helpers/held-clock";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_DSL_CONFIG } from "../../src/config/default-dsl-config";
import { SessionUsageStore } from "../../src/daemon/cache/session-usage-store";
import { settledPrices } from "../helpers/prices";
import { assembleFacts } from "../../src/daemon/facts-assembly";
import { composePayload } from "../../src/renderer/render-payload";
import {
  readingsOf,
  settledLanes,
  type PayloadInputs,
} from "../../src/daemon/readings";
import { sessionIdOf } from "../../src/daemon/foundations/session-id";
import { ContextProvider } from "../../src/daemon/cache/context-provider";
import { MetricsProvider } from "../../src/daemon/cache/metrics-provider";
import { EMPTY_HISTORY_DEPTH } from "../../src/renderer/settings-history";
import { systemTimekeeper } from "../../scripts/lib/system-clock";
import type { ViewFacts } from "../../src/renderer-interface/request-context";
import { checkedHook } from "../../scripts/lib/hook-data";
import { instantOf } from "../../src/utils/instant";
import { ABSENT } from "../../src/utils/outcome";
import { NO_CONFIG_FILE } from "../helpers/config-file-facts";
import { hostOf } from "../../scripts/lib/host";
import {
  absentOwners,
  readTranscriptLanes,
  declaredRendererOf,
  type FixtureOwners,
  withTranscriptLanes,
} from "../../scripts/lib/draw-fixtures/payload-owners";
import { globalsFor } from "../../scripts/lib/draw-fixtures/selection";
import { TEST_ENVIRONMENT } from "../helpers/session-environment";
import { mainChain } from "../helpers/transcript-records";
import { transcriptWindows } from "../helpers/transcript-windows";
import { EMPTY_ENV_HINTS } from "../../scripts/lib/draw-fixtures/view-facts";

const SID = sessionIdOf("hook-split");
const AT = instantOf(new Date(1_700_000_000_000));
const DRAW = {
  sources: [],
  effective: globalsFor(DEFAULT_DSL_CONFIG),
  configFacts: NO_CONFIG_FILE,
  history: EMPTY_HISTORY_DEPTH,
  back: 0,
};

// A prompt and the reply that answered it, with the reply's usage.
function transcript(path: string): void {
  writeFileSync(
    path,
    mainChain.user({ at: new Date("2026-05-31T00:00:00.000Z"), content: "hello" }) +
      mainChain.assistant({
        at: new Date("2026-05-31T00:00:04.000Z"),
        id: "msg-1",
        requestId: "req-1",
        model: "claude-opus-4-8",
        usage: { input_tokens: 1_200, output_tokens: 300 },
        stopReason: "end_turn",
        content: [],
      }),
  );
}

// One session's hook, its instantaneous fields set from `n`.
function hookAt(
  path: string,
  n: number,
): Pick<ViewFacts, "sighting" | "sections"> {
  return checkedHook({
    hook_event_name: "Status",
    session_id: SID,
    transcript_path: path,
    cwd: "/tmp",
    model: { id: "claude-opus-4-8", display_name: "Opus" },
    workspace: { current_dir: "/tmp", project_dir: "/tmp", added_dirs: [] },
    cost: {
      total_cost_usd: n,
      total_duration_ms: n * 100_000,
      total_api_duration_ms: n * 1_000,
      total_lines_added: n * 10,
      total_lines_removed: n * 3,
    },
    context_window: {
      context_window_size: n * 100_000,
      used_percentage: n,
      remaining_percentage: 100 - n,
      current_usage: {
        input_tokens: n * 500,
        cache_creation_input_tokens: 0,
        cache_read_input_tokens: 0,
      },
    },
  });
}

let dir: string;
const stores: SessionUsageStore[] = [];
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "ccb-hook-split-"));
});
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  rmSync(dir, { recursive: true, force: true });
});

// A request under `hook` over owners of its own, so what one hook's
// refresh stores cannot reach the other's document.
function inputsOf(hook: Pick<ViewFacts, "sighting" | "sections">) {
  const owners = absentOwners(TEST_ENVIRONMENT);
  const { ledger } = owners;
  const usageStore = new SessionUsageStore({ windows: transcriptWindows(),
    ledger,
    timeZone: SAMPLE_REGION.timeZone,
    prices: settledPrices,
    clock: systemTimekeeper,
    host: hostOf({}, { home: dir }),
  });
  stores.push(usageStore);
  const deps = withTranscriptLanes({
    ...owners,
    usageStore,
    contextProvider: new ContextProvider({ windows: transcriptWindows(), ledger, clock: systemTimekeeper }),
    metricsProvider: new MetricsProvider({ windows: transcriptWindows(), ledger, clock: systemTimekeeper }),
    log: () => {},
  } satisfies FixtureOwners);
  return {
    ...hook,
    deps,
    cwd: "/tmp",
    hints: EMPTY_ENV_HINTS,
  } satisfies PayloadInputs;
}

test("two hooks that differ only in their instantaneous fields read one document and compose two payloads", async () => {
  const path = join(dir, "t.jsonl");
  transcript(path);
  const one = inputsOf(hookAt(path, 1));
  const two = inputsOf(hookAt(path, 2));

  // Each document is its own hook's read of the lanes, so a hook value either
  // one stored would show as a difference.
  const documentOf = async (inputs: ReturnType<typeof inputsOf>) => {
    await readTranscriptLanes(
      inputs.deps,
      inputs,
      heldClock(new Date(1_700_000_000_000)),
    );
    return assembleFacts(
      undefined,
      SID,
      readingsOf(
        inputs,
        settledLanes(ABSENT, {
          plugins: new Map(),
          runs: new Map(),
          env: [],
          unknown: [],
        }),
      ),
      daemonFactsOf(),
      AT,
      NO_DISPLAY_ISSUES,
    );
  };
  const document = await documentOf(one);
  expect(await documentOf(two)).toEqual(document);
  // The folds answered: a document of pending facts would be equal too.
  expect(document.builtins.session).toMatchObject({ kind: "ok" });
  expect(document.builtins.context).toMatchObject({ kind: "ok" });
  expect(document.builtins.metrics).toMatchObject({ kind: "ok" });

  const payloadOf = (inputs: ReturnType<typeof inputsOf>) =>
    composePayload(
      document,
      {
        sighting: inputs.sighting,
        sections: inputs.sections,
        hints: inputs.hints,
        home: inputs.deps.home,
      },
      { ...DRAW, declaredRenderer: declaredRendererOf(DRAW.effective, inputs.sighting) },
    );
  const first = payloadOf(one);
  const second = payloadOf(two);
  expect([first.session, second.session]).toMatchObject([
    { cost: 1 },
    { cost: 2 },
  ]);
  expect([first.context, second.context]).toEqual([
    { totalTokens: 500, contextLeft: 99, maxTokens: 100_000 },
    { totalTokens: 1_000, contextLeft: 98, maxTokens: 200_000 },
  ]);
  expect([first.metrics, second.metrics]).toMatchObject([
    { responseTime: 1, sessionDuration: 100, linesAdded: 10, linesRemoved: 3 },
    { responseTime: 2, sessionDuration: 200, linesAdded: 20, linesRemoved: 6 },
  ]);
  // What the transcript said is the same in both: its tokens and its turns.
  for (const payload of [first, second]) {
    expect(payload.session).toMatchObject({ tokens: 1_500 });
    expect(payload.metrics).toMatchObject({
      messageCount: 1,
      lastResponseTime: 4,
    });
  }
  // Nothing else differs but the hook's own fields as the payload spreads
  // them, and the burn rate, which is cost over duration.
  const rest = ({
    session: _session,
    context: _context,
    metrics: _metrics,
    burn: _burn,
    cost: _cost,
    context_window: _window,
    ...others
  }: typeof first & {
    readonly cost?: unknown;
    readonly context_window?: unknown;
  }) => others;
  expect(rest(first)).toEqual(rest(second));
});
