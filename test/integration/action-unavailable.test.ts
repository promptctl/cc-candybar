// [LAW:verifiable-goals] An action may name a declared variable saying why it
// cannot act in the session a draw is for. Driven through the real loader and
// draw: where the reason is set, the region is drawn as its author bound it,
// current mark included, with no link, and `{{ unavailable }}` says why. The
// payload carries no tmux pane, so every `slash` action here cannot act.

import { withoutCheckout } from "../helpers/working-directory";
import { SAMPLE_REGION } from "../../scripts/lib/draw-fixtures/sample-region.js";
import { drawPayload } from "../../scripts/lib/draw-fixtures/draw-payload";
import { parseAndValidate } from "../../scripts/lib/draw-fixtures/parse-and-validate";
import { VariableStore } from "../../src/var-system/store";
import { SourceRegistry } from "../../src/var-system/sources";
import { registerDslConfig } from "../../src/dsl/render";
import { SessionState } from "../../src/renderer/session-state";
import { listResolvablePaletteNames } from "../../src/themes/policy";
import { DEFAULT_DSL_CONFIG } from "../../src/config/default-dsl-config";
import { recordRender } from "../helpers/click";
import { instantOf } from "../../src/utils/instant";
import { systemTimekeeper } from "../../scripts/lib/system-clock";
import { sessionIdOf } from "../../src/daemon/foundations/session-id";
import type { Run } from "../../src/render/frame";

const S1 = sessionIdOf("s1");
const ALLOWED = new Set(listResolvablePaletteNames());
const OPTS = {
  endcaps: "powerline" as const,
  colorCompatibility: "truecolor" as const,
  wrap: true,
  padding: 0,
  width: Number.POSITIVE_INFINITY,
};
const PAYLOAD = { session_id: "s1", workspace: { current_dir: "/tmp/proj" } };
const NEEDS_TMUX = "needs Claude Code running in a tmux pane";

const config = (actions: string, template: string): string => `{
  variables: {
    panel: { kind: 'state', key: 'panel', default: 'open' },
    why: { kind: 'state', key: 'why', default: '' },
  },
  actions: { ${actions} },
  segments: { bar: { template: '${template}', fg: 'foreground' } },
  root: 'bar',
}`;

const load = (src: string) =>
  parseAndValidate("<user>", src, ALLOWED, DEFAULT_DSL_CONFIG);

// The runs of one draw, with the session's `why` state set to `why`.
function draw(src: string, why = ""): readonly Run[] {
  const cfg = load(src);
  const sessionState = new SessionState();
  sessionState.take(S1, null, null);
  sessionState.set(S1, "why", why);
  const store = new VariableStore(systemTimekeeper);
  const registry = new SourceRegistry({ store, region: SAMPLE_REGION, defaultEmptyValue: "", sessionState });
  const compiled = registerDslConfig(cfg, registry, withoutCheckout("/tmp/proj"));
  recordRender(sessionState, S1);
  const { frame } = drawPayload(
    cfg,
    compiled,
    store,
    registry,
    PAYLOAD,
    instantOf(new Date()),
    OPTS,
  );
  registry.dispose();
  return frame.rows.flatMap((row) => row.runs);
}
const textOfRuns = (runs: readonly Run[]): string =>
  runs.map((run) => run.text).join("");
const runOf = (runs: readonly Run[], text: string): Run => {
  const run = runs.find((r) => r.text.includes(text));
  if (run === undefined) throw new Error(`no run draws "${text}"`);
  return run;
};
const regionOf = (run: Run) => {
  const { link } = run;
  if (typeof link === "string" || link?.kind !== "action")
    throw new Error(`"${run.text}" draws no action link`);
  return link.region;
};

const OWN_REASON = `open: { set: 'panel', to: 'open', unavailable: 'why' },`;
const SAY_WHY =
  '{{ action "open" "go" }}{{ with unavailable "open" }} {{ . }}{{ end }}';

describe("an action that names why it cannot act", () => {
  test("while the reason is set, the region keeps its current mark, takes no link, and unavailable says why", () => {
    const runs = draw(config(OWN_REASON, SAY_WHY), "needs the panel");
    const go = runOf(runs, "go");
    expect(go.link).toBeUndefined();
    expect(go.attrs).toContain("bold");
    expect(textOfRuns(runs)).toContain("go needs the panel");
  });

  test("while the reason is empty, the region links and unavailable says nothing", () => {
    const runs = draw(config(OWN_REASON, SAY_WHY));
    expect(regionOf(runOf(runs, "go"))?.name).toBe("open");
    expect(textOfRuns(runs)).not.toContain("needs");
  });

  test("a variable no config declares is refused at load, naming it", () => {
    expect(() =>
      load(
        config(
          `open: { set: 'panel', to: 'open', unavailable: 'nowhere' },`,
          '{{ action "open" "go" }}',
        ),
      ),
    ).toThrow(/actions\.open unavailable names "nowhere", which is not a declared variable/);
  });

  test("a do that fires a slash outside tmux takes no link", () => {
    const runs = draw(
      config(
        `open: { set: 'panel', to: 'open' }, review: { slash: '/review' }, both: { do: ['open', 'review'] },`,
        '{{ action "both" "go" }}{{ with unavailable "both" }} {{ . }}{{ end }}',
      ),
    );
    expect(runOf(runs, "go").link).toBeUndefined();
    expect(textOfRuns(runs)).toContain(`go ${NEEDS_TMUX}`);
  });

  test("a gesture that cannot act is left unbound, and the region's own click still links", () => {
    const runs = draw(
      config(
        `copyIt: { copy: 'x', on: { right: 'review', middle: 'open' } }, review: { slash: '/review' }, open: { set: 'panel', to: 'open' },`,
        '{{ action "copyIt" "go" }}',
      ),
    );
    const region = regionOf(runOf(runs, "go"));
    expect(region?.name).toBe("copyIt");
    expect(Object.keys(region?.gestures ?? {})).toEqual(["middle"]);
  });

  test("a carousel whose open action cannot act draws its label without a link", () => {
    const src = `{
      variables: {
        why: { kind: 'state', key: 'why', default: '' },
        list: { kind: 'state', key: 'list', default: 'closed' },
        pick: { kind: 'state', key: 'pick', default: 'a' },
      },
      actions: {
        apply: { set: 'pick', from: ['a', 'b'] },
        openList: { set: 'list', to: 'open', unavailable: 'why' },
      },
      segments: { bar: { template: '{{ carousel "apply" "openList" "pick" }}', fg: 'foreground' } },
      root: 'bar',
    }`;
    expect(runOf(draw(src), "pick").link).toBeDefined();
    expect(runOf(draw(src, "needs the list"), "pick").link).toBeUndefined();
  });

  test("a second member is refused, naming the call", () => {
    expect(
      textOfRuns(
        draw(
          config(
            OWN_REASON,
            '{{ action "open" "go" }}{{ unavailable "open" "a" "b" }}',
          ),
        ),
      ),
    ).toContain('unavailable "open": takes at most 1 optional argument');
  });
});
