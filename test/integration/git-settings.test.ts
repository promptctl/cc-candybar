// The bundled `gitaculous` segment declares which optional facts a placement
// shows (brandon-segment-settings-i4n.u36). Each case places the segment twice
// on one bar — a bare copy on every default and a copy with one setting off —
// so it pins both the setting's effect and that two copies never share a value.
import { withoutCheckout } from "../helpers/working-directory";
import { SAMPLE_REGION } from "../../scripts/lib/draw-fixtures/sample-region.js";
import { drawPayload } from "../../scripts/lib/draw-fixtures/draw-payload";
import { unscriptedRuns } from "../../scripts/lib/draw-fixtures/fake-launcher";
import { DEFAULT_DSL_CONFIG } from "../../src/config/default-dsl-config";
import { parseAndValidate } from "../../scripts/lib/draw-fixtures/parse-and-validate";
import { registerDslConfig } from "../../src/dsl/render";
import { VariableStore } from "../../src/var-system/store";
import { SourceRegistry } from "../../src/var-system/sources";
import { SessionState } from "../../src/renderer/session-state";
import { listResolvablePaletteNames } from "../../src/themes/policy";
import { placementSettingKey } from "../../src/config/edit-chrome";
import { instantOf } from "../../src/utils/instant";
import { systemTimekeeper } from "../../scripts/lib/system-clock";
import { sessionIdOf } from "../../src/daemon/foundations/session-id";

const SESSION = sessionIdOf("s1");

// The instant every case is drawn at.
const AT_SEC = 1_700_000_000;

// Every optional fact present, so each setting has something to take away.
const GIT = {
  branch: "feature",
  repoName: "repo",
  sha: "abc1234",
  staged: 1,
  unstaged: 2,
  untracked: 3,
  conflicts: 0,
  ahead: 2,
  behind: 1,
  upstream: "origin/feature",
  operation: "rebase",
  stash: 1,
  status: "dirty",
  // Five minutes before the instant every case is drawn at.
  committedAt: AT_SEC - 300,
};

type Detail = "collapsed" | "expanded";

// The text each of two placements draws: `full` (bare) and `lean` (`settings`).
function renderPair(
  settings: Record<string, boolean>,
  detail: Detail,
  session: Readonly<Record<string, string>> = {},
  helpers: Readonly<Record<string, string>> = {},
): { full: string; lean: string } {
  const config = parseAndValidate(
    "<user>",
    JSON.stringify({
      helpers,
      root: {
        h: [
          { seg: "gitaculous", id: "full" },
          { seg: "gitaculous", id: "lean", settings },
        ],
      },
    }),
    new Set(listResolvablePaletteNames()),
    DEFAULT_DSL_CONFIG,
  );
  const sessionState = new SessionState();
  sessionState.take(SESSION, null, null);
  sessionState.set(SESSION, "git-detail", detail);
  for (const [key, value] of Object.entries(session)) {
    sessionState.set(SESSION, key, value);
  }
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
    const { segments } = drawPayload(
      config,
      compiled,
      store,
      registry,
      {
        session_id: SESSION,
        cwd: "/tmp",
        workspace: { current_dir: "/tmp" },
        git: GIT,
      },
      instantOf(new Date(AT_SEC * 1000)),
      {
        endcaps: "powerline",
        colorCompatibility: "truecolor",
        wrap: true,
        padding: 0,
        width: Number.POSITIVE_INFINITY,
      },
      undefined,
    );
    const textOf = (id: string): string =>
      (segments.get(id) ?? [])
        .map((t) => t.plain)
        .join("")
        .trim();
    return { full: textOf("full"), lean: textOf("lean") };
  } finally {
    registry.dispose();
  }
}

describe("gitaculous settings", () => {
  test("a gitPaint override that hides the ahead count leaves one separator before the behind count", () => {
    const { full } = renderPair(
      {},
      "collapsed",
      {},
      {
        gitPaint: '{{ if ne .text "+2" }}{{ .text }}{{ end }}',
      },
    );
    expect(full).toBe("⎇ feature -1 SU? ▸");
  });

  test("every default reproduces the segment without settings", () => {
    expect(renderPair({}, "collapsed")).toEqual({
      full: "⎇ feature +2/-1 SU? ▸",
      lean: "⎇ feature +2/-1 SU? ▸",
    });
    const { full, lean } = renderPair({}, "expanded");
    expect(full).toBe(
      "(git) repo [rebase] abc1234 SU? ⎇ feature [origin/feature +2/-1] (1 stashed) ◷ 5m ◂",
    );
    expect(lean).toBe(full);
  });

  // Turning a setting off removes exactly its fact — with its own leading
  // space — from every form that shows it, and from no other copy.
  test.each([
    ["aheadBehind", "collapsed", " +2/-1"],
    ["aheadBehind", "expanded", " +2/-1"],
    ["flags", "collapsed", " SU?"],
    ["flags", "expanded", " SU?"],
    ["operation", "expanded", " [rebase]"],
    ["upstream", "expanded", " [origin/feature +2/-1]"],
    ["sha", "expanded", " abc1234"],
    ["stash", "expanded", " (1 stashed)"],
    ["age", "expanded", " ◷ 5m"],
  ] as const)("%s off drops %s's %j", (setting, detail, fact) => {
    const { full, lean } = renderPair({ [setting]: false }, detail as Detail);
    expect(full).toContain(fact);
    expect(lean).toBe(full.replace(fact, ""));
  });

  // Configure mode's pick is a session string: "false" must read as false,
  // or the fact would stay after the user unticks it on the bar.
  test("a configure-mode draft turns a fact off in its copy only", () => {
    const { full, lean } = renderPair({}, "expanded", {
      [placementSettingKey({ id: "lean", segment: "gitaculous" }, "sha")]:
        "false",
    });
    expect(full).toContain(" abc1234");
    expect(lean).toBe(full.replace(" abc1234", ""));
  });

  // Adding one setting to the bundled segment keeps the six it inherits, which
  // the bundled pieces go on reading.
  test("a file's settings merge by name over the bundled ones", () => {
    const config = parseAndValidate(
      "<user>",
      JSON.stringify({
        segments: {
          gitaculous: {
            settings: {
              compact: { label: "c", domain: "bool", default: false },
            },
          },
        },
      }),
      new Set(listResolvablePaletteNames()),
      DEFAULT_DSL_CONFIG,
    );
    expect(Object.keys(config.segments.gitaculous!.settings ?? {})).toEqual(
      expect.arrayContaining(["compact", "sha", "flags", "upstream"]),
    );
  });

  // A piece reads its fact's setting, so a template of the user's own that
  // calls it without declaring that setting is refused at load — at the
  // CALLER, the one place the fix goes, naming the helper it reached through.
  const load = (decl: object) =>
    parseAndValidate(
      "<user>",
      JSON.stringify({ ...decl, root: { h: ["mySha"] } }),
      new Set(listResolvablePaletteNames()),
      DEFAULT_DSL_CONFIG,
    );
  test.each([
    '{{ template "gitSha" . }}',
    '{{ with include "gitSha" . }}{{ . }}{{ end }}',
    '{{ . | include "gitSha" }}',
  ])("a segment calling a piece must declare its setting: %s", (template) => {
    const withSettings = (settings: object) =>
      load({
        segments: { mySha: { template, settings } },
      });
    expect(() => withSettings({})).toThrow(
      /segments\.mySha\.template[^\n]*"\.settings\.sha" through helper "gitSha", but segment "mySha" has no setting "sha"/,
    );
    expect(() =>
      withSettings({ sha: { label: "sha", domain: "bool", default: true } }),
    ).not.toThrow();
  });

  test("a variable calling a piece is told only a segment has settings", () => {
    expect(() =>
      load({
        variables: {
          shaText: { kind: "template", template: '{{ template "gitSha" . }}' },
        },
        segments: { mySha: { template: "{{ .shaText }}" } },
      }),
    ).toThrow(
      /through helper "gitSha", but only a segment's own templates have settings/,
    );
  });

  test("a segment-local variable is told the same, whatever the segment declares", () => {
    expect(() =>
      load({
        segments: {
          mySha: {
            template: "{{ .mySha.text }}",
            settings: { sha: { label: "sha", domain: "bool", default: true } },
            vars: {
              text: { kind: "template", template: '{{ template "gitSha" . }}' },
            },
          },
        },
      }),
    ).toThrow(
      /through helper "gitSha", but only a segment's own templates have settings/,
    );
  });
});
