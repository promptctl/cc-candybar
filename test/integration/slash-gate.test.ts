// [LAW:verifiable-goals] A `slash` control is drawn wherever it is laid, and
// carries a click exactly where that click has a pane to type into; where it
// has none, the control takes no click and the tray says what it needs. Each of
// the client's three tmux answers — a pane, "not in tmux", and nothing (a
// client too old to say) — is driven through the daemon's own payload assembly
// (payloadOf) and the real spine (registerDslConfig + drawDsl), over the
// bundled default with the bar's bundled slash controls on it: the `commands`
// tray and `autocompact`, and, with its door open, the settings menu's own.

import { withoutCheckout } from "../helpers/working-directory";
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
import { EMPTY_ENV_HINTS } from "../../scripts/lib/draw-fixtures/view-facts";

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
const BUNDLED_SLASH = `{ globals: {}, root: { h: ['commands', 'autocompact'] } }`;
async function bar(
  hints: ClientHints,
  { menu, user = BUNDLED_SLASH }: { readonly menu: boolean; readonly user?: string },
): Promise<{ text: string; lines: string[]; arms: string[] }> {
  const config = parseAndValidate(
    "<user>",
    user,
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
  sessionState.take(SID, null, null);
  const store = new VariableStore(systemTimekeeper);
  const registry = new SourceRegistry({ store, region: SAMPLE_REGION, defaultEmptyValue: "", sessionState });
  const compiled = registerDslConfig(config, registry, withoutCheckout("/tmp"));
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
  // Open the door by the write its own link carries, then its session tab, so
  // the menu's tray is on the bar too.
  const door = linkUrls(render())
    .flatMap((u) => effectsOf(u))
    .flatMap((e) => landingsOf(config, e))
    .find((l) => l.key === "candybar.menu" && l.member !== DISCLOSURE_CLOSED)!;
  if (menu) {
    sessionState.set(SID, door.key, door.member);
    // Then its ⚡ session tab, by the write that tab's link carries.
    const tab = linkUrls(render())
      .flatMap((u) => effectsOf(u))
      .flatMap((e) => landingsOf(config, e))
      .find((l) => l.key === "candybar.tab" && l.member === "session")!;
    sessionState.set(SID, tab.key, tab.member);
  }
  const raw = render();
  registry.dispose();
  const effects = linkUrls(raw).flatMap((u) => effectsOf(u));
  return {
    text: textOf(raw),
    lines: effects
      .filter((e) => e.verb === VERB_SLASH)
      .map((e) => e.args[1]!),
    // The confirm keys a link arms: /clear's, where its arm can act.
    arms: effects
      .filter((e) => e.args[2] === "armed")
      .map((e) => e.args[1]!),
  };
}

const NEEDS = "needs Claude Code running in a tmux pane";
const IN_TMUX: ClientHints = {
  ...EMPTY_ENV_HINTS,
  tmux: { socket: "/tmp/tmux.sock", pane: "%7", server: 1, truecolor: null },
};
const occurrences = (text: string, part: string): number =>
  text.split(part).length - 1;

describe("slash controls and the session's tmux pane", () => {
  test.each<[string, ClientHints]>([
    ["not in tmux", EMPTY_ENV_HINTS],
  ])(
    "%s: the bar's tray stays, takes no click and says what it needs; the window reads alone",
    async (_name, hints) => {
      const { text, lines, arms } = await bar(hints, { menu: false });
      expect(lines).toEqual([]);
      // /clear's arm cannot arm a confirm that could never fire.
      expect(arms).toEqual([]);
      expect(text).toContain(`/compact /model /clear ${NEEDS}`);
      expect(text).toContain("⇲ 400.0K");
      expect(text).not.toMatch(/⇲ 400\.0K\s*[−+↺]/);
    },
  );

  test.each<[string, ClientHints]>([
    ["not in tmux", EMPTY_ENV_HINTS],
  ])(
    "%s: the menu's tray and auto-compact controls stay, take no click and say what they need",
    async (_name, hints) => {
      const { text, lines } = await bar(hints, { menu: true });
      expect(text).toContain("🎨 look");
      expect(lines).toEqual([]);
      expect(occurrences(text, `/compact /model /clear ${NEEDS}`)).toBe(2);
      expect(text).toMatch(new RegExp(`⇲ 400\\.0K( [−+↺])+ ${NEEDS}`));
    },
  );

  // The need is the verb's, so a button a user declares, with no `when`, is
  // withheld the same way, and `unavailable` says why.
  const OWN = `{
    actions: { review: { slash: '/review' } },
    segments: {
      mine: {
        template: '{{ action "review" "⌕ review" }}{{ with unavailable "review" }} {{ . }}{{ end }}',
      },
    },
    root: { h: ['mine'] },
  }`;
  test("a user's own slash button outside tmux takes no click and says what it needs", async () => {
    const { text, lines } = await bar(EMPTY_ENV_HINTS, { menu: false, user: OWN });
    expect(lines).toEqual([]);
    expect(text).toContain(`⌕ review ${NEEDS}`);
  });
  test("a user's own slash button in a tmux pane clicks and says nothing more", async () => {
    const { text, lines } = await bar(IN_TMUX, { menu: false, user: OWN });
    expect(lines).toEqual(["/review"]);
    expect(text).toContain("⌕ review");
    expect(text).not.toContain(NEEDS);
  });

  test("in a tmux pane every slash control clicks, and none says it needs one", async () => {
    const { text, lines, arms } = await bar(IN_TMUX, { menu: true });
    expect(lines).toEqual(expect.arrayContaining(["/compact", "/model"]));
    expect(arms.some((key) => key.endsWith("clear.armed"))).toBe(true);
    expect(lines.some((line) => line.startsWith("/autocompact"))).toBe(true);
    expect(text).not.toContain(NEEDS);
    expect(text).toMatch(/⇲ 400\.0K( [−+↺])+/);
  });
});
