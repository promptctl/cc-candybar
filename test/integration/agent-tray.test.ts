// [LAW:verifiable-goals] The settings menu's agent buttons: in its session
// tab, one button per agent candybar can start, each a click that opens a tmux
// window in the project running `cc-candybar launch <agent>` through the
// cc-candybar beside the bundle the session's client reported. Drawn through
// the daemon's own payload assembly and the real spine, with the menu opened
// by the writes its own links carry.

import { withoutCheckout } from "../helpers/working-directory";
import { SAMPLE_REGION } from "../../scripts/lib/draw-fixtures/sample-region.js";
import { drawPayload } from "../../scripts/lib/draw-fixtures/draw-payload";
import { textOf, type Frame } from "../../src/render/frame";
import { linkUrls } from "../helpers/frame";
import { parseAndValidate } from "../../scripts/lib/draw-fixtures/parse-and-validate";
import { VariableStore } from "../../src/var-system/store";
import { SourceRegistry } from "../../src/var-system/sources";
import { registerDslConfig } from "../../src/dsl/render";
import { SessionState } from "../../src/renderer/session-state";
import { listResolvablePaletteNames } from "../../src/themes/policy";
import { DEFAULT_DSL_CONFIG } from "../../src/config/default-dsl-config";
import { globalsFor } from "../../scripts/lib/draw-fixtures/selection";
import type { ClientHints } from "../../src/daemon/foundations/protocol";
import { VERB_RUN } from "../../src/click/wire";
import { ABSENT, ok } from "../../src/utils/outcome";
import { effectsOf, landingsOf } from "../helpers/click";
import { DISCLOSURE_CLOSED } from "../../src/config/disclosure";
import { NO_CONFIG_FILE } from "../helpers/config-file-facts";
import { instantOf } from "../../src/utils/instant";
import {
  absentOwners,
  fakeActivity,
  fakeAutoCompact,
  fakeContext,
  fakeGit,
  fakeMetrics,
  fakeTmux,
  fakeUsage,
  requestPayload,
  type FixtureOwners,
} from "../../scripts/lib/draw-fixtures/payload-owners";
import { systemTimekeeper } from "../../scripts/lib/system-clock";
import { sessionIdOf } from "../../src/daemon/foundations/session-id";
import { TEST_ENVIRONMENT } from "../helpers/session-environment";
import { EMPTY_ENV_HINTS } from "../../scripts/lib/draw-fixtures/view-facts";
import { STARTABLE_AGENTS } from "../../src/agents/registry";
import { SETTINGS_NS } from "../../src/config/reserved-names";

const SID = sessionIdOf("agent-tray");
const PROJECT = "/work/app";
const HOOK_DATA = {
  hook_event_name: "Status",
  session_id: SID,
  transcript_path: "/tmp/transcript.jsonl",
  cwd: PROJECT,
  model: { id: "claude-opus-4-7", display_name: "Opus" },
  workspace: { current_dir: PROJECT, project_dir: PROJECT, added_dirs: [] },
};
// The client a session reports: the bundle it runs, so the buttons run the
// cc-candybar installed beside it.
const CLIENT = {
  client: {
    kind: "native",
    bundle: "/opt/candybar/dist/index.mjs",
    source: null,
  },
} as const;
const CANDYBAR = "/opt/candybar/bin/cc-candybar";
const IN_TMUX: ClientHints = {
  ...EMPTY_ENV_HINTS,
  ...CLIENT,
  tmux: { socket: "/tmp/tmux.sock", pane: "%7", server: 1, truecolor: null },
};

// The settings menu's session tab for a session whose client reported
// `hints`: its text, and each run link's action and evaluated arguments.
async function sessionTab(hints: ClientHints): Promise<{
  text: string;
  runs: ReadonlyArray<{ action: string; evaluated: string }>;
}> {
  const config = parseAndValidate(
    "<user>",
    "{ globals: {} }",
    new Set(listResolvablePaletteNames()),
    DEFAULT_DSL_CONFIG,
  );
  const deps = {
    ...absentOwners(TEST_ENVIRONMENT),
    gitProvider: fakeGit(async () => ABSENT),
    usageStore: fakeUsage({ usage: async () => ABSENT, today: () => ABSENT }),
    contextProvider: fakeContext(async () => ABSENT),
    metricsProvider: fakeMetrics(async () => ABSENT),
    activityProvider: fakeActivity(async () => ABSENT),
    tmuxService: fakeTmux(async () => ok("work")),
    autoCompact: fakeAutoCompact(() => ok(400_000)),
    log: () => {},
  } satisfies FixtureOwners;
  const payload = await requestPayload(
    HOOK_DATA,
    instantOf(new Date()),
    deps,
    undefined,
    globalsFor(DEFAULT_DSL_CONFIG),
    hints,
    NO_CONFIG_FILE,
  );
  const sessionState = new SessionState();
  sessionState.take(SID, null, null);
  const store = new VariableStore(systemTimekeeper);
  const registry = new SourceRegistry({
    store,
    region: SAMPLE_REGION,
    defaultEmptyValue: "",
    sessionState,
  });
  try {
    const compiled = registerDslConfig(
      config,
      registry,
      withoutCheckout("/tmp"),
    );
    const render = (): Frame =>
      drawPayload(
        config,
        compiled,
        store,
        registry,
        payload,
        instantOf(new Date()),
        {
          endcaps: "powerline",
          colorCompatibility: "truecolor",
          wrap: true,
          padding: 0,
          width: Number.POSITIVE_INFINITY,
        },
      ).frame;
    const landing = (key: string, member?: string) =>
      linkUrls(render())
        .flatMap((url) => effectsOf(url))
        .flatMap((effect) => landingsOf(config, effect))
        .find(
          (l) =>
            l.key === key &&
            (member === undefined
              ? l.member !== DISCLOSURE_CLOSED
              : l.member === member),
        )!;
    // Open the door, then its ⚡ session tab, by the writes their links carry.
    const door = landing("candybar.menu");
    sessionState.set(SID, door.key, door.member);
    const tab = landing("candybar.tab", "session");
    sessionState.set(SID, tab.key, tab.member);
    const frame = render();
    return {
      text: textOf(frame),
      runs: linkUrls(frame)
        .flatMap((url) => effectsOf(url))
        .filter((effect) => effect.verb === VERB_RUN)
        .map(({ args: [, action = "", evaluated = ""] }) => ({
          action,
          evaluated,
        })),
    };
  } finally {
    registry.dispose();
  }
}

describe("the settings menu's agent buttons", () => {
  test("in a tmux pane, each startable agent is a button that launches it in a new window of the project", async () => {
    const { text, runs } = await sessionTab(IN_TMUX);
    for (const { agent } of STARTABLE_AGENTS)
      expect(text).toContain(`▶ ${agent.displayName}`);
    expect(runs.map(({ action }) => action)).toEqual(
      STARTABLE_AGENTS.map(({ agent }) => `${SETTINGS_NS}agents.${agent.id}`),
    );
    STARTABLE_AGENTS.forEach(({ agent }, i) =>
      expect(runs[i]!.evaluated).toContain(
        JSON.stringify([
          "tmux",
          "new-window",
          "-c",
          PROJECT,
          CANDYBAR,
          "launch",
          agent.id,
        ]).slice(1, -1),
      ),
    );
  });

  test("outside tmux the buttons stay, take no click and say what they need", async () => {
    const { text, runs } = await sessionTab({ ...EMPTY_ENV_HINTS, ...CLIENT });
    for (const { agent } of STARTABLE_AGENTS)
      expect(text).toContain(`▶ ${agent.displayName}`);
    expect(runs).toEqual([]);
    expect(text).toContain("needs Claude Code running in a tmux pane");
  });
});
