import { withoutCheckout } from "../helpers/working-directory";
import { RefreshLedger } from "../../src/utils/refresh-ledger";
import { SAMPLE_REGION } from "../../scripts/lib/draw-fixtures/sample-region.js";
import { manualWatcherRegistry } from "../../scripts/lib/draw-fixtures/directory-watches";
// brandon-unfiled-3248.8ro6, step 4e (the data half): a view's payload is
// derived and a draw writes no input. So a cache policy over the payload — a
// selection slot's `.effective`, a key over the drawn depth — re-runs its
// source in the turn the fact it reads moves, never inside a draw; and a
// policy over a fact of the draw's own instant, or a rule reading a slot's
// `.effective`, is refused at load.
//
// [LAW:behavior-not-structure] Each run of a shell appends a line to a file,
// so "spawns once" is a count of lines, and "in the turn the fact moved" is
// the run in flight before any draw.

import { TEST_SESSION } from "../../scripts/lib/draw-fixtures/payload-session";
import { processLauncher } from "../helpers/host";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { observable, runInAction } from "mobx";
import { parseAndValidate } from "../../scripts/lib/draw-fixtures/parse-and-validate";
import { shellGate } from "../helpers/shell-gate";
import { DEFAULT_DSL_CONFIG } from "../../src/config/default-dsl-config";
import { inForceInputs, resolveEffectiveGlobals } from "../../src/config/effective-globals";
import type { ValidatedConfig } from "../../src/config/dsl-types";
import { bindView } from "../../src/dsl/parts";
import { drawDsl, registerDslConfig } from "../../src/dsl/render";
import { SessionState } from "../../src/renderer/session-state";
import { SourceRegistry, VariableStore } from "../../src/var-system";
import { instantOf } from "../../src/utils/instant";
import { systemTimekeeper } from "../../scripts/lib/system-clock";
import { SourceRuns } from "../../src/daemon/source-runs";
import { collectedRuns } from "../../scripts/lib/draw-fixtures/referenced-runs";
import { TEST_ENV, TEST_ENVIRONMENT } from "../helpers/session-environment";
import { drawnSelection } from "../../scripts/lib/draw-fixtures/selection";

const AT = instantOf(new Date(2026, 9, 25, 12, 0, 0));
const RUN_WITHIN_MS = 5_000;

const OPTS = {
  endcaps: "plain" as const,
  colorCompatibility: "truecolor" as const,
  wrap: true,
  padding: 1,
  width: 160,
};

// A view of `config` whose source answers the payload a test moves and the
// runs its holder holds, as the host holds a session's, and the count of the
// runs its `probe` shell made.
function viewOver(
  config: ValidatedConfig,
  payload: Record<string, unknown>,
  runs: string,
) {
  const store = new VariableStore(systemTimekeeper);
  const registry = new SourceRegistry({ store, region: SAMPLE_REGION, defaultEmptyValue: "", sessionState: new SessionState() });
  const compiled = registerDslConfig(config, registry, withoutCheckout(os.tmpdir()));
  const answer = observable.box(payload, { deep: false });
  const ledger = new RefreshLedger();
  const sourceRuns = new SourceRuns({
    ledger,
    watchers: manualWatcherRegistry(systemTimekeeper),
    launcher: processLauncher,
    clock: systemTimekeeper,
  });
  const reference = collectedRuns({ sourceRuns, ledger }, registry, TEST_ENVIRONMENT);
  const selections = resolveEffectiveGlobals(
    config,
    () => null,
    () => false,
  );
  const selection = drawnSelection(selections);
  bindView(compiled, store, registry, {
    session: TEST_SESSION,
    payload: () => answer.get(),
    ...reference.readings,
    selections: () => selections,
  });
  return {
    // The stragglers once every run the view names answered, or `withinMs`
    // passed.
    settled: (withinMs: number) => reference.settled(AbortSignal.timeout(withinMs)),
    // A request's arrival: the payload moves, in one turn.
    // What the holder answers for the run a variable names.
    fact: (name: string) =>
      reference.readings.run(registry.namedRuns().get(name)?.digest ?? ""),
    arrive: (next: Record<string, unknown>) =>
      runInAction(() => answer.set(next)),
    draw: () =>
      drawDsl(
        config,
        compiled,
        store,
        registry,
        inForceInputs(selection),
        AT,
        OPTS,
        selection,
      ),
    runs: (): number =>
      fs.existsSync(runs)
        ? fs.readFileSync(runs, "utf8").split("\n").filter(Boolean).length
        : 0,
    dispose: () => {
      registry.dispose();
      reference.close();
      sourceRuns.close();
    },
  };
}

describe("a cache policy over the view's payload", () => {
  let dir: string;
  let runs: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "ccb-derived-"));
    runs = path.join(dir, "runs");
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  test("a key over a style rule's .effective runs in the turn its data moves, never in a draw", async () => {
    const gate = shellGate(path.join(dir, "gate"));
    const config = parseAndValidate(
      "<test>",
      `{
        globals: { style: '{{ if .hot }}vivid{{ else }}none{{ end }}' },
        styles: { vivid: { chromaScale: 1.4 } },
        variables: {
          hot: { kind: "input", path: "hot", type: "boolean", default: false },
          probe: {
            kind: "shell",
            command: "echo run >> ${runs}; ${gate.hold}; echo ran",
            cache: { key: "{{ .style.effective }}" },
          },
        },
        segments: { s: { template: "{{ .probe }}" } },
        root: { h: ["s"] },
      }`,
    );
    const view = viewOver(config, { hot: false }, runs);
    try {
      expect(await view.settled(RUN_WITHIN_MS)).toEqual([]);
      expect(view.runs()).toBe(1);
      view.draw();
      view.draw();
      expect(await view.settled(RUN_WITHIN_MS)).toEqual([]);
      expect(view.runs()).toBe(1);
      // The data the rule reads moves: the rule settles on another name, and
      // the key's run starts in that turn, before any draw.
      gate.close();
      view.arrive({ hot: true });
      expect(await view.settled(0)).toEqual(["probe"]);
      gate.open();
      expect(await view.settled(RUN_WITHIN_MS)).toEqual([]);
      expect(view.runs()).toBe(2);
      view.draw();
      view.draw();
      expect(await view.settled(RUN_WITHIN_MS)).toEqual([]);
      expect(view.runs()).toBe(2);
    } finally {
      view.dispose();
    }
  });

  // The registry's publish compares a run's fact by reference, so a run whose
  // answer moved nothing answers the same fact, and nothing re-publishes it.
  test("a run that moved nothing answers the same fact", async () => {
    const config = parseAndValidate(
      "<test>",
      `{
        variables: {
          probe: { kind: "shell", command: "echo ran", cache: { never: true } },
        },
        segments: { s: { template: "{{ .probe }}" } },
        root: { h: ["s"] },
      }`,
    );
    const view = viewOver(config, {}, runs);
    try {
      expect(await view.settled(RUN_WITHIN_MS)).toEqual([]);
      const first = view.fact("probe");
      expect(first.reading).toMatchObject({ kind: "ok" });
      view.arrive({ moved: true });
      expect(view.fact("probe")).toBe(first);
    } finally {
      view.dispose();
    }
  });

  test("a key over readableOn at colour depth 256 runs once, whatever draws", async () => {
    const config = parseAndValidate(
      "<test>",
      `{
        variables: {
          probe: {
            kind: "shell",
            command: "echo run >> ${runs}; echo ran",
            cache: { key: '{{ readableOn "#e72abb" "#2e082f" 4.5 }}' },
          },
        },
        segments: { s: { template: "{{ .probe }}" } },
        root: { h: ["s"] },
      }`,
    );
    const view = viewOver(
      config,
      { colorCompatibility: { effective: "256" } },
      runs,
    );
    try {
      expect(await view.settled(RUN_WITHIN_MS)).toEqual([]);
      for (let frame = 0; frame < 3; frame++) view.draw();
      expect(await view.settled(RUN_WITHIN_MS)).toEqual([]);
      expect(view.runs()).toBe(1);
    } finally {
      view.dispose();
    }
  });
});

// A rate ends with the turn its samples measured, which the transcript says,
// so the session's speed is a value of its payload, not of the draw.
test("a cache key over the burn-rate history loads", () => {
  expect(() =>
    parseAndValidate(
      "<test>",
      `{ variables: { p: { kind: "shell", command: "true",
        cache: { key: "{{ .speed.history }}" } } } }`,
      undefined,
      DEFAULT_DSL_CONFIG,
    ),
  ).not.toThrow();
});

describe("a policy or rule over what the draw answers is refused at load", () => {
  const load = (source: string) => () =>
    parseAndValidate("<test>", source, undefined, DEFAULT_DSL_CONFIG);
  const TTL = /re-run it on a period instead: cache: \{ ttl: "<duration>" \}/;

  test.each(["animationSpeed", "transitions", "engine"])(
    "a key over %s depends on which renderer is drawing",
    (name) => {
      expect(load(`{ variables: { p: { kind: "shell", command: "true",
        cache: { key: "{{ .${name}.effective }}" } } } }`))
        .toThrow(`cache.key reads "${name}.effective", which reads the draw's "${name}"`);
    },
  );

  test("a key over an individual renderer's preference can be cached", () => {
    expect(load(`{ variables: { p: { kind: "shell", command: "true",
      cache: { key: "{{ .tmuxTransitions.effective }}" } } } }`)).not.toThrow();
  });

  test("a key over a lane's feeds", () => {
    expect(
      load(`{ variables: { p: { kind: "shell", command: "true",
        cache: { key: "{{ .feeds.pane.fps }}" } } } }`),
    ).toThrow(
      /cache\.key reads "feeds\.pane\.fps", which reads the draw's "feeds"/,
    );
    expect(
      load(`{ variables: { p: { kind: "shell", command: "true",
        cache: { key: "{{ .feeds.pane.fps }}" } } } }`),
    ).toThrow(TTL);
  });

  test("a depends_on over who the draw is for", () => {
    expect(
      load(`{ variables: { p: { kind: "shell", command: "true",
        cache: { depends_on: ["drawing.fps"] } } } }`),
    ).toThrow(
      /cache\.depends_on names "drawing\.fps", which reads the draw's "drawing"/,
    );
  });

  test("a key over a slot whose rule calls the clock", () => {
    expect(
      load(`{
        globals: { style: '{{ if eq (mod (unixEpoch now) 2) 0 }}vivid{{ else }}none{{ end }}' },
        variables: { p: { kind: "shell", command: "true",
          cache: { key: "{{ .style.effective }}" } } },
      }`),
    ).toThrow(
      /cache\.key reads "style\.effective", which reads the style rule, which calls "now"/,
    );
  });

  test("a rule reading a source whose cache policy reads a slot's .effective", () => {
    expect(
      load(`{
        globals: { palette: '{{ if eq .probe "x" }}nord{{ else }}dracula{{ end }}' },
        variables: { probe: { kind: "shell", command: "echo x",
          cache: { key: "{{ .theme.effective }}" } } },
      }`),
    ).toThrow(
      /globals\.palette reads "probe", whose cache\.key reads "theme\.effective", the palette's own name/,
    );
    expect(
      load(`{
        globals: { style: '{{ if eq .probe "x" }}vivid{{ else }}none{{ end }}' },
        variables: {
          picked: { kind: "template", template: "{{ .style.effective }}" },
          probe: { kind: "shell", command: "echo x",
            cache: { depends_on: ["picked"] } },
        },
      }`),
    ).toThrow(
      /globals\.style reads "probe", whose cache\.depends_on reads "picked", which reads "style\.effective", the style's own name/,
    );
  });

  test("a rule reading a slot's .effective, its own or another's", () => {
    expect(
      load(
        `{ globals: { effect: '{{ if eq .theme.effective "nord" }}pulse{{ else }}none{{ end }}' } }`,
      ),
    ).toThrow(
      /globals\.effect reads "theme\.effective", the palette's own name: a rule decides that name, so it cannot read it/,
    );
  });
});

// The collector answers a run whose declaration threw with that throw, so the
// view reads it as the run's failure and no wait hangs on a run never read.
test("a run whose declaration throws reads as its failure, naming the throw", async () => {
  const store = new VariableStore(systemTimekeeper);
  const registry = new SourceRegistry({ store, region: SAMPLE_REGION, defaultEmptyValue: "", sessionState: new SessionState() });
  registry.declareShell("probe", "echo hi", {
    cwd: os.tmpdir(),
    env: [],
    parse: { kind: "text", default: undefined },
    cache: { kind: "never" },
  });
  const reference = collectedRuns(
    {
      ledger: new RefreshLedger(),
      sourceRuns: {
        declare: () => { throw new Error("watch bug"); },
      },
    },
    registry,
    TEST_ENVIRONMENT,
  );
  try {
    expect(await reference.settled(AbortSignal.timeout(1000))).toEqual([]);
    const probe = registry.namedRuns().get("probe");
    expect(probe && reference.readings.run(probe.digest).reading).toMatchObject({
      kind: "failed",
      reason: expect.stringContaining("watch bug"),
    });
  } finally {
    reference.close();
    registry.dispose();
  }
});
