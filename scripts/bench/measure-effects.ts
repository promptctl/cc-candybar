// Run each case in a fresh process, e.g.
// pnpm exec tsx scripts/bench/effect-reference.ts --menu --loops four --mode retained
import { PER_RENDERER } from "../../src/config/globals-fields";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { Oklch } from "@promptctl/rich-js";
import { WINDOW_GESTURES } from "../../src/bar-window/page-engine";
import { DEFAULT_CLICK_MODE } from "../../src/config/click-mode";
import { DEFAULT_DSL_CONFIG } from "../../src/config/default-dsl-config";
import { SETTINGS_ANCHOR, SETTINGS_OPEN } from "../../src/config/door";
import { MOVING_FPS } from "../../src/config/lanes";
import type { RenderedLine } from "../../src/dsl/node-registry";
import { registerDslConfig, type SceneSample } from "../../src/dsl/render";
import { NOTHING_READ } from "../../src/dsl/view-source";
import { SessionEffects } from "../../src/render/effect";
import { cellWidth } from "../../src/render/picker";
import { pointerFacts } from "../../src/render/pointer-facts";
import { parseSessionPicks } from "../../src/renderer-interface/stored-state";
import { SessionState } from "../../src/renderer/session-state";
import {
  isColorCompatibility,
  LOOP_NAMES,
  namedEffect,
} from "../../src/themes/policy";
import { sourceDigest } from "../../src/source-digest";
import { instantOf } from "../../src/utils/instant";
import { SourceRegistry } from "../../src/var-system/sources";
import { VariableStore } from "../../src/var-system/store";
import { bindSample } from "../lib/draw-fixtures/draw-payload";
import { parseAndValidate } from "../lib/draw-fixtures/parse-and-validate";
import { sessionOfPayload } from "../lib/draw-fixtures/payload-session";
import { samplePayload } from "../lib/draw-fixtures/sample-payload";
import { SAMPLE_REGION } from "../lib/draw-fixtures/sample-region";
import { globalsFor, selectionFor } from "../lib/draw-fixtures/selection";
import { systemTimekeeper } from "../lib/system-clock";
import { captureEnvironment } from "./environment";
import { distributionOf } from "./stats";

const environment = captureEnvironment();
// Hash the resolved distribution, including the consumer's installed patches.
const distributionRoot = new URL(
  "./",
  import.meta.resolve("@promptctl/rich-js"),
);
const distributionPath = fileURLToPath(distributionRoot);
const manifest = JSON.parse(
  readFileSync(new URL("../package.json", distributionRoot), "utf8"),
);
if (
  manifest.name !== "@promptctl/rich-js" ||
  typeof manifest.version !== "string"
)
  throw Error(
    "The resolved rich-js distribution has no matching package manifest",
  );
const richJs = {
  version: manifest.version,
  distSha256: sourceDigest(distributionPath),
};
const { values } = parseArgs({
  options: {
    menu: { type: "boolean", default: false },
    loops: { type: "string", default: "four" },
    mode: { type: "string", default: "full" },
    depth: { type: "string", default: "truecolor" },
    width: { type: "string", default: "146" },
    "text-length": { type: "string" },
    frames: { type: "string", default: "120" },
    searches: { type: "boolean", default: false },
    verify: { type: "boolean", default: false },
  },
});
const { menu, loops, mode, depth, searches, verify } = values;
if (verify && searches) throw Error("Run --verify and --searches separately");
const width = Number(values.width),
  frames = Number(values.frames);
if (
  !Number.isSafeInteger(frames) ||
  frames < 2 ||
  !Number.isSafeInteger(width) ||
  width < 1
)
  throw Error("Expected at least two frames and a positive column count");
if (mode !== "full" && mode !== "retained")
  throw Error("Expected --mode full or retained");
if (!isColorCompatibility(depth))
  throw Error("Unknown terminal color depth: " + depth);
const textLength =
  values["text-length"] === undefined
    ? undefined
    : Number(values["text-length"]);
if (
  textLength !== undefined &&
  (!Number.isSafeInteger(textLength) || textLength < 1 || textLength > width)
)
  throw Error(
    "--text-length must be a positive cell count within the viewport",
  );
if (menu && textLength !== undefined)
  throw Error(
    "Use --menu for the bundled Look menu or --text-length for a one-segment control",
  );
const effect = namedEffect(
  loops === "four"
    ? "shimmer+pulse+sparkle+wheel"
    : loops === "all"
      ? LOOP_NAMES.join("+")
      : loops,
);
if (!effect) throw Error("Unknown effect selection: " + loops);

// [LAW:one-source-of-truth] Both cases consume the bundled configuration and
// the same fitted draw that serves the window. No effect is reimplemented here.
const config = parseAndValidate(
  "<effect-reference>",
  textLength === undefined
    ? "{}"
    : JSON.stringify({
        segments: { sampleText: { template: "x".repeat(textLength) } },
        root: { h: ["sampleText"] },
      }),
  undefined,
  DEFAULT_DSL_CONFIG,
);
const state = new SessionState();
const store = new VariableStore(systemTimekeeper);
const registry = new SourceRegistry({ store, region: SAMPLE_REGION, defaultEmptyValue: "", sessionState: state });
// Feed every display tick to the renderer. Neighboring palette bins and held
// rows depend on the preceding sample, including during the settling period.
const hz = 120;
const warmup = 3 * hz;
const epochMs = 1800000000000;
const instant = (index: number) =>
  instantOf(new Date(epochMs + Math.round((index * 1000) / hz)));
const payload = samplePayload(config, globalsFor(config), null, instant(0));
const look = parseSessionPicks({
  [SETTINGS_ANCHOR]: SETTINGS_OPEN,
  "candybar.tab": "look",
});
if (look.kind !== "ok") throw Error(look.reason);
state.take(sessionOfPayload(payload), menu ? look.value : null, null);
const compiled = registerDslConfig(config, registry, {
  cwd: "/tmp",
  checkout: null,
});
const draw = bindSample(
  config,
  compiled,
  store,
  registry,
  {
    ...payload,
    drawing: { by: "feed", fps: MOVING_FPS, surface: "window" },
    ...pointerFacts(
      { gestures: WINDOW_GESTURES, hover: null },
      DEFAULT_CLICK_MODE,
      null,
    ),
  },
  {
    endcaps: "powerline",
    colorCompatibility: depth,
    wrap: true,
    padding: 1,
    width,
  },
  selectionFor(config, {
    effect,
    effects: new SessionEffects<RenderedLine>("bench"),
    [PER_RENDERER.transitions.key("web")]: false,
    renderer: "web",
    drawingRenderer: "web",
    [PER_RENDERER.animationSpeed.key("web")]: "20x",
    retainScene: mode === "retained",
  }),
  NOTHING_READ,
);

// Collect caller and exact input counts only in a separate diagnostic process.
// [LAW:verifiable-goals] Capturing stacks or hashing rows inside the timing
// would make the measurement a cost of the observer.
type Kind = "firstDraw" | "warmDraw" | "sample" | "refit";
const costs: Record<Kind, number[]> = {
  firstDraw: [],
  warmDraw: [],
  sample: [],
  refit: [],
};
const calls = new Map<string, Map<string, number>>();
let kind: Kind = "firstDraw";
let traceFrame = true;
const original = Oklch.bracketLuminance;
if (searches)
  Oklch.bracketLuminance = function trace(color, luminance, shift = 0) {
    if (!traceFrame) return original.call(this, color, luminance, shift);
    const stack = new Error().stack
      ?.split("\n")
      .filter((line) => line.includes(distributionRoot.href));
    const caller =
      stack
        ?.slice(0, 2)
        .map((line) => line.trim().replace(/^.*\/dist\//, ""))
        .join(" <- ") || "unresolved";
    const key = kind + " " + caller;
    let frequencies = calls.get(key);
    if (!frequencies) calls.set(key, (frequencies = new Map()));
    const input = JSON.stringify([color.hex, color.alpha, luminance, shift]);
    frequencies.set(input, (frequencies.get(input) ?? 0) + 1);
    return original.call(this, color, luminance, shift);
  };

try {
  let scene: SceneSample | undefined;
  const answer = verify ? createHash("sha256") : undefined;
  const steadyAnswer = verify ? createHash("sha256") : undefined;
  const observed: number[] = [];
  const templateEvaluations = {
    first: 0,
    steady: 0,
    unchangedFrames: 0,
    max: 0,
  };
  let due = Infinity;
  type EarlyFrame = { index: number; path: "sample" | "draw"; ms: number };
  let firstTick: EarlyFrame | null = null;
  let firstDue: EarlyFrame | null = null;
  for (let index = 0; index < frames + warmup + 1; index++) {
    const at = instant(index);
    const isDue = index > 0 && !firstDue && at >= due;
    traceFrame = index === 0 || index > warmup;
    const started = performance.now();
    kind = "sample";
    const sampled = scene?.(at);
    let result;
    let fitted;
    if (sampled) {
      result = sampled;
    } else {
      if (index === 0) kind = "firstDraw";
      else kind = mode === "full" ? "warmDraw" : "refit";
      const drawn = draw(at);
      fitted = drawn;
      result = drawn.frame;
      scene = drawn.sample;
    }
    const elapsed = performance.now() - started;
    if (fitted && (fitted.warnings.length || fitted.frame.pending.length)) {
      throw Error(
        `Incomplete frame ${index}: ${JSON.stringify({ warnings: fitted.warnings, pending: fitted.frame.pending })}`,
      );
    }
    const evaluated = fitted?.evaluated ?? 0;
    if (index === 0) templateEvaluations.first = evaluated;
    if (index > warmup) {
      templateEvaluations.steady += evaluated;
      if (evaluated === 0) templateEvaluations.unchangedFrames++;
      templateEvaluations.max = Math.max(templateEvaluations.max, evaluated);
    }
    if (index === 1 || isDue) {
      const early: EarlyFrame = {
        index,
        path: sampled ? "sample" : "draw",
        ms: elapsed,
      };
      if (index === 1) firstTick = early;
      if (isDue) firstDue = early;
    }
    if (index === 0 || index > warmup) costs[kind].push(elapsed);
    // Compare all rows, including styled glyphs, links and cell attributes,
    // at identical instants on both releases and both draw paths.
    if (answer) {
      const rows = JSON.stringify(result.rows) + "\n";
      answer.update(rows);
      if (index > warmup) steadyAnswer?.update(rows);
    }
    if (index === 0) {
      due = result.nextChange;
      for (const row of result.rows)
        observed.push(cellWidth(row.runs.map((run) => run.text).join("")));
      if (
        textLength !== undefined &&
        (observed.length !== 1 ||
          !result.rows[0]?.runs
            .map((run) => run.text)
            .join("")
            .includes("x".repeat(textLength)))
      ) {
        throw Error(
          "The text-length control must fit its whole segment and chrome on one row",
        );
      }
    }
  }
  const distribution = Object.fromEntries(
    Object.entries(costs).map(([name, ms]) => [
      name,
      ms.length ? distributionOf(ms) : null,
    ]),
  );
  const byCaller = Array.from(calls, ([caller, counts]) => ({
    caller,
    calls: Array.from(counts.values()).reduce((sum, n) => sum + n, 0),
    distinctInputs: counts.size,
    commonInputs: Array.from(counts, ([input, count]) => ({ input, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 3),
  }));
  console.log(
    JSON.stringify(
      {
        environment,
        mobxNodeEnv: process.env.NODE_ENV,
        richJs,
        surface: "window",
        initialDueMs: Number.isFinite(due) ? (due - instant(0)) * 1000 : null,
        mode,
        menu,
        width,
        textLength: textLength ?? null,
        depth,
        loops: effect.name,
        frames,
        warmup,
        hz,
        templateEvaluations,
        firstRowWidths: observed,
        ...(answer
          ? {
              rowsSha256: answer.digest("hex"),
              steadyRowsSha256: steadyAnswer!.digest("hex"),
            }
          : searches
            ? { byCaller }
            : { milliseconds: distribution, firstTick, firstDue }),
      },
      null,
      2,
    ),
  );
} finally {
  Oklch.bracketLuminance = original;
  registry.dispose();
}
