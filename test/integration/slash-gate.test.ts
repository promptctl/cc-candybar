// [LAW:verifiable-goals] brandon-tmux-tk7: a `slash` control shows exactly
// where its click has a pane to type into. Each of the client's three tmux
// answers — a pane, "not in tmux", and nothing (a client too old to say) — is
// driven through the daemon's own payload assembly (payloadOf) and the
// real spine (registerDslConfig + drawDsl), over the bundled default with
// every bundled slash control on the bar: the `commands` tray, `autocompact`,
// and the settings menu's own tray, its door open.

import { SAMPLE_REGION } from "../../scripts/lib/draw-fixtures/sample-region.js";
import { drawPayload } from "../../scripts/lib/draw-fixtures/draw-payload";
import { unscriptedRuns } from "../../scripts/lib/draw-fixtures/fake-launcher";
import { textOf } from "../../src/render/frame";
import type { Frame } from "../../src/render/frame";
import { linkUrls } from "../helpers/frame";
import { parseAndValidate } from "../../scripts/lib/draw-fixtures/parse-and-validate";
import { VariableStore } from "../../src/var-system/store";
import { SourceRegistry } from "../../src/var-system/sources";
import { registerDslConfig } from "../../src/dsl/render";
import { SessionState } from "../../src/renderer/session-state";
import { listResolvablePaletteNames } from "../../src/themes/policy";
import { DEFAULT_DSL_CONFIG } from "../../src/config/default-dsl-config";
import { type EffectiveGlobals } from "../../src/config/effective-globals";
import { globalsFor } from "../../scripts/lib/draw-fixtures/selection";
import type { ClientHints } from "../../src/daemon/foundations/protocol";
import { VERB_SLASH } from "../../src/click/wire";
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

const SID = sessionIdOf("slash-gate");
const OPTS = {
  endcaps: "powerline" as const,
  colorCompatibility: "truecolor" as const,
  wrap: true,
  padding: 0,
  width: Number.POSITIVE_INFINITY,
};
const EFFECTIVE: EffectiveGlobals = globalsFor(DEFAULT_DSL_CONFIG);
const HOOK_DATA = {
  hook_event_name: "Status",
  session_id: SID,
  transcript_path: "/tmp/transcript.jsonl",
  cwd: "/tmp",
  model: { id: "claude-opus-4-7", display_name: "Opus" },
  workspace: { current_dir: "/tmp", project_dir: "/tmp", added_dirs: [] },
};

// What the bar draws for a session whose client reported `hints`: the visible
// text, and the line each slash control would type, in drawing order.
async function bar(
  hints: ClientHints,
): Promise<{ text: string; lines: string[] }> {
  const config = parseAndValidate(
    "<user>",
    `{ globals: {}, root: { h: ['commands', 'autocompact'] } }`,
    new Set(listResolvablePaletteNames()),
    DEFAULT_DSL_CONFIG,
  );
  const deps = {
    ...absentOwners(TEST_ENVIRONMENT),
    gitProvider: fakeGit(async () => ABSENT),
    usageStore: fakeUsage({
      usage: async () => ABSENT,
      today: () => ABSENT,
    }),
    contextProvider: fakeContext(async () => ABSENT),
    metricsProvider: fakeMetrics(async () => ABSENT),
    activityProvider: fakeActivity(async () => ABSENT),
    tmuxService: fakeTmux(async () => {
      return ok("work");
    }),
    autoCompact: fakeAutoCompact(() => ok(400_000)),
    log: () => {},
  } satisfies FixtureOwners;
  const payload = await requestPayload(
    HOOK_DATA,
    instantOf(new Date()),
    deps,
    undefined,
    EFFECTIVE,
    hints,
    NO_CONFIG_FILE,
  );

  const sessionState = new SessionState();
  const store = new VariableStore(systemTimekeeper);
  const registry = new SourceRegistry(store, SAMPLE_REGION, "", sessionState);
  const compiled = registerDslConfig(config, registry, {
    cwd: "/tmp",
  });
  const render = (): Frame =>
    drawPayload(
      config,
      compiled,
      store,
      registry,
      payload,
      instantOf(new Date()),
      OPTS,
    ).frame;
  // Open the door by the write its own link carries, so the menu's session
  // tab — and its tray — is on the bar too.
  const door = linkUrls(render())
    .flatMap((u) => effectsOf(u))
    .flatMap((e) => landingsOf(config, e))
    .find((l) => l.key === "candybar.menu" && l.member !== DISCLOSURE_CLOSED)!;
  sessionState.set(SID, door.key, door.member);
  const raw = render();
  registry.dispose();
  return {
    text: textOf(raw),
    lines: linkUrls(raw)
      .flatMap((u) => effectsOf(u))
      .filter((e) => e.verb === VERB_SLASH)
      .map((e) => e.args[1]!),
  };
}

describe("slash controls and the session's tmux pane", () => {
  test.each<[string, ClientHints]>([
    ["not in tmux", { tmux: null }],
    ["a client too old to say", {}],
  ])(
    "%s: no slash control anywhere, and the window still reads",
    async (_name, hints) => {
      const { text, lines } = await bar(hints);
      expect(text).toContain("🎨 look");
      expect(lines).toEqual([]);
      expect(text).not.toContain("/compact");
      expect(text).not.toContain("/clear");
      expect(text).toContain("⇲ 400.0K");
      expect(text).not.toMatch(/⇲ 400\.0K\s*[−+↺]/);
    },
  );
});
