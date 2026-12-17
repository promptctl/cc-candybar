// [LAW:verifiable-goals] brandon-doctor-v62x.tgp: whether a frame moves is read
// off the cells it drew, so a template's `frames` moves the bar exactly as an
// effect does, and a bar with neither is still.

import { withoutCheckout } from "../helpers/working-directory";
import { SAMPLE_REGION } from "../../scripts/lib/draw-fixtures/sample-region.js";
import { drawPayload } from "../../scripts/lib/draw-fixtures/draw-payload";
import { unscriptedRuns } from "../../scripts/lib/draw-fixtures/fake-launcher";
import { picked, selectionFor } from "../../scripts/lib/draw-fixtures/selection";
import { SessionState } from "../../src/renderer/session-state";
import { VariableStore } from "../../src/var-system/store";
import { SourceRegistry } from "../../src/var-system/sources";
import { registerDslConfig } from "../../src/dsl/render";
import type { DrawnMotion } from "../../src/render/drawn-motion";
import type { Frame } from "../../src/render/frame";
import type { ColorCompatibility } from "../../src/themes/policy";
import { DEFAULT_DSL_CONFIG } from "../../src/config/default-dsl-config";
import type { Instant } from "../../src/utils/instant";
import { parseAndValidate } from "../../scripts/lib/draw-fixtures/parse-and-validate";
import { systemTimekeeper } from "../../scripts/lib/system-clock";

const AT = 1_800_000_000 as Instant;

// The one frame a config of one `cell` segment draws, under the globals given
// (JSON5 text), at the colour depth given.
function frameOf(
  template: string,
  globals = "{}",
  root = '{ h: ["cell"] }',
  picks: Readonly<Record<string, string>> = {},
  colorCompatibility: ColorCompatibility = "truecolor",
): Frame {
  const config = parseAndValidate(
    "<test>",
    `{ globals: ${globals}, segments: { cell: { template: ${JSON.stringify(template)} } }, root: ${root} }`,
    undefined,
    DEFAULT_DSL_CONFIG,
  );
  const store = new VariableStore(systemTimekeeper);
  const registry = new SourceRegistry({ store, region: SAMPLE_REGION, defaultEmptyValue: "", sessionState: new SessionState() });
  const compiled = registerDslConfig(config, registry, withoutCheckout("/tmp"));
  try {
    return drawPayload(
      config,
      compiled,
      store,
      registry,
      { session_id: "s" },
      AT,
      {
        endcaps: "powerline",
        colorCompatibility,
        wrap: true,
        padding: 1,
        width: 160,
      },
      selectionFor(config, {}, picked(picks)),
    ).frame;
  } finally {
    registry.dispose();
  }
}

// The motion of that frame.
const motionOf = (...args: Parameters<typeof frameOf>): DrawnMotion =>
  frameOf(...args).motion;

describe("a drawn frame says whether it moves", () => {
  test("a bar of still text under no effect is still", () => {
    expect(motionOf("still")).toBe("still");
  });

  test("a template's frames move it, with no effect on", () => {
    expect(motionOf('{{ frames 1 "a" 1 "b" }}')).toBe("moves");
  });

  test("the bar's effect moves it", () => {
    expect(motionOf("still", '{ effect: "pulse" }')).toBe("moves");
  });

  test("an effect rule that names no effect now can move it later", () => {
    expect(motionOf("still", `{ effect: '{{ "none" }}' }`)).toBe("can-move");
  });

  test("a placement wearing its own effect, hidden now, can move it later", () => {
    expect(
      motionOf(
        "still",
        "{}",
        `{ h: [{ seg: "cell", when: "{{ false }}", settings: { effect: "pulse" } }, "model"] }`,
      ),
    ).toBe("can-move");
  });

  // A session's pick of `none` is a decision: the rule it outranks arms nothing.
  test("a session's pick of no effect over an effect rule is still", () => {
    expect(
      motionOf("still", `{ effect: '{{ "pulse" }}' }`, undefined, {
        effect: "none",
      }),
    ).toBe("still");
  });

  test("placements that fade as they come and go can move it later", () => {
    expect(motionOf("still", "{ nativeTransitions: true }")).toBe("can-move");
  });
});

// [LAW:verifiable-goals] candybar-animation-wbxz.014: a frame says when it
// next changes, on the wall clock, whatever drew what changes — so a feed draws
// it then. `AT` is a whole even second: a `frames 1 "a" 1 "b"` shows "a" and
// turns a second later at 1x.
describe("a drawn frame says when it next changes, on the wall clock", () => {
  const nextOf = (...args: Parameters<typeof frameOf>): number =>
    frameOf(...args).nextChange;

  test("a still bar never changes", () => {
    expect(nextOf("still")).toBe(Infinity);
  });

  test("countdown, age and ETA schedule their next displayed number on wall time", () => {
    expect(nextOf(`{{ minutesUntilReset ${AT + 30} }}`)).toBeCloseTo(AT + 0.001, 6);
    expect(nextOf(`{{ minutesUntilReset ${AT + 29} }}`)).toBe(Infinity);
    expect(nextOf(`{{ elapsedSeconds ${AT - 90} }}`)).toBe(AT + 1);
    expect(nextOf(`{{ etaMinutes 50 ${AT + 290 * 60} 300 }}`)).toBe(AT + 30);
    expect(nextOf(`{{ etaMinutes 50 ${AT + 299 * 60} 300 }}`)).toBe(AT + 4 * 60);
    expect(nextOf(`{{ etaMinutes 0 ${AT + 290 * 60} 300 }}`)).toBe(Infinity);
  });

  test("a template's frames turn at their beat, and at the session's speed", () => {
    expect(nextOf('{{ frames 1 "a" 1 "b" }}')).toBe(AT + 1);
    expect(
      nextOf('{{ frames 1 "a" 1 "b" }}', '{ nativeSpeed: "5x" }'),
    ).toBeCloseTo(AT + 0.2, 6);
  });

  test("a readout of real time turns on the wall clock at any speed", () => {
    expect(
      nextOf('{{ realtimeFrames 1 "a" 1 "b" }}', '{ nativeSpeed: "5x" }'),
    ).toBe(AT + 1);
  });

  const step = '0.25 (color "primary") 0.25 (color "secondary")';
  const fast = '{ nativeSpeed: "20x" }';

  test.each(["stepped", "realtimeStepped"])("an unused %s value leaves the frame still", (func) => {
    const template = `{{ $unused := ${func} ${step} }}plain`;
    const frame = frameOf(template, fast);
    expect(frame.nextChange).toBe(Infinity);
    expect(frame.motion).toBe("still");
  });

  test.each([["stepped", 0.25 / 20], ["realtimeStepped", 0.25]] as const)(
    "%s used as paint schedules the next change on its timeline",
    (func, seconds) => {
      expect(nextOf(`{{ fg (${func} ${step}) "x" }}`, fast)).toBeCloseTo(AT + seconds, 6);
    },
  );

  test("a branch using a stepped value schedules its next decision", () => {
    const template = `{{ if eq (stepped ${step}) (color "primary") }}changed{{ end }}`;
    expect(nextOf(template, fast)).toBeCloseTo(AT + 0.25 / 20, 6);
  });

  test("the bundled effort gauge moves at max, and below it is still", () => {
    const gauge = (level: string): string =>
      `{{ template "effortGauge" (dict "effort" (dict "level" "${level}" "glyphs" "? a b c d")) }}`;
    for (const level of ["low", "medium", "high", "xhigh"])
      expect([level, nextOf(gauge(level))]).toEqual([level, Infinity]);
    expect(nextOf(gauge("max"))).toBe(AT + 1);
  });

  test("the soonest of a frame's changes is its next", () => {
    expect(
      nextOf(
        '{{ frames 1 "a" 1 "b" }}{{ fg (stepped 0.25 (color "primary") 0.25 (color "secondary")) "x" }}',
      ),
    ).toBe(AT + 0.25);
  });

  test("a continuous effect changes at once, with a template's frames beside it", () => {
    expect(nextOf("still", '{ effect: "pulse" }')).toBe(AT);
    expect(nextOf('{{ frames 1 "a" 1 "b" }}', '{ effect: "pulse" }')).toBe(AT);
  });

  // An effect moves colours, and at no colour depth there are none to move.
  test("an effect at no colour depth changes nothing: the frame is still", () => {
    expect(nextOf("still", '{ effect: "pulse" }', undefined, {}, "none")).toBe(
      Infinity,
    );
    expect(
      motionOf("still", '{ effect: "pulse" }', undefined, {}, "none"),
    ).toBe("still");
  });
});
