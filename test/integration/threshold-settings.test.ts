import { placementReader } from "../../src/renderer/setting-drafts";
// [LAW:verifiable-goals] brandon-settings-coverage-g4p.lx2 — the bundled
// thresholds and budgets are per-placement settings, driven through the real
// spine: the bundled default merged under a file, its synthesis, the render,
// and configure mode's clicks dispatched through the real verb handlers.
//
//   - Lowering block's warning threshold from the bar recolours the cell on
//     the next render.
//   - A pick that would put a ramp's stops out of order is refused with a
//     reason naming both settings — never written, never sorted.
//   - A file that puts them out of order, or still declares a retired
//     threshold variable, fails to load and says what to write instead.

import type { Frame } from "../../src/render/frame";
import { backgroundsOf, linkUrls } from "../helpers/frame";
import {
  picked,
  selectionFor,
} from "../../scripts/lib/draw-fixtures/selection";
import { arrange, configurePlacement } from "../helpers/configure";
import { getThemePalette } from "@promptctl/rich-js";
import { parseAndValidate } from "../../scripts/lib/draw-fixtures/parse-and-validate";
import { SessionState } from "../../src/renderer/session-state";
import { listResolvablePaletteNames } from "../../src/themes/policy";
import { effectsOf, CLICK_VERBS } from "../helpers/click";
import { buildRig } from "../helpers/rig";
import {
  configureMember,
  EDIT_MODE_KEY,
} from "../../src/config/loader/edit-mode";
import { placementSettingKey } from "../../src/config/edit-chrome";
import { DEFAULT_DSL_CONFIG } from "../../src/config/default-dsl-config";
import { durableConfig, type DurableConfig } from "../helpers/durable-config";
import { lastClickError } from "../../src/daemon/foundations/click-error";
import { sessionIdOf } from "../../src/daemon/foundations/session-id";

const ALLOWED = new Set(listResolvablePaletteNames());
const SID = sessionIdOf("s1");
// A theme whose decoration never wears its `warning`: textual-dark's `accent`
// IS its warning (#FEA62B), so a calm accent cell there draws the very colour
// this test reads as "past the threshold".
const THEME = "nord";
const RESETS_AT = 4_102_444_800; // 2100-01-01 — `when: gt .resetsAt 0` fires

// Every placement here is a segment placed bare, so its id is its segment's.
const bare = (id: string) => ({ preset: "default", id, segment: id });

const withRoot = (root: string): string => `{ root: ${root} }`;
const BLOCK_ONLY = withRoot("{ v: [ { h: ['block'] } ] }");

const load = (src: string) =>
  parseAndValidate("<test>", src, ALLOWED, DEFAULT_DSL_CONFIG);

let durable: DurableConfig;
beforeEach(() => {
  durable = durableConfig("cc-candybar-thresholds-");
});
afterEach(() => {
  durable.dispose();
});

function thresholdBar(src: string, utilization: number) {
  durable.write(src);
  const sessionState = new SessionState();
  durable.seedOrigin(sessionState, SID);
  const rig = buildRig({
    source: src,
    label: "<test>",
    base: DEFAULT_DSL_CONFIG,
    palettes: ALLOWED,
    sessionId: SID,
    sessionState,
    history: durable.historyFor,
    host: durable.host,
  });
  const { config } = rig;
  const render = (): Frame =>
    rig.draw({
      payload: {
        session_id: SID,
        project_dir: "/tmp/proj",
        block: { nativeUtilization: utilization, resetsAt: RESETS_AT },
      },
      opts: { width: 200 },
      selection: selectionFor(config, {}, picked({ theme: THEME })),
    }).frame;
  // The one stepper link that steps `setting` of `id` by `by`.
  const stepper = (id: string, setting: string, by: number): string => {
    const key = placementSettingKey(bare(id), setting);
    const hits = linkUrls(render()).filter((u) =>
      effectsOf(u).some((e) => e.args[1] === key && e.args[2] === String(by)),
    );
    expect(hits).toHaveLength(1);
    return hits[0]!;
  };
  const pick = (id: string, setting: string): string | null =>
    rig.ctx.edits.view.get(SID, placementSettingKey(bare(id), setting));
  // `rig.click` goes through the verb the URL names — `dispatch` included,
  // which is what turns a refused effect into the bar's transient `candybar.clickError`.
  return { ...rig, render, stepper, pick };
}

// The background a palette role is drawn with.
const roleBg = (role: string): string => getThemePalette(THEME)!.get(role)!.hex;

describe("block's thresholds are settings configure mode steps", () => {
  test("lowering the warning threshold from the bar recolours the cell on the next render", async () => {
    const rt = thresholdBar(BLOCK_ONLY, 45);
    configurePlacement(rt.ctx, SID, "default", "block");
    // 45% sits under the bundled warnAt of 50: calm.
    expect(backgroundsOf(rt.render())).not.toContain(roleBg("warning"));
    // The stepper strides by the declared step, 5: one click lands on 45.
    await rt.click(rt.stepper("block", "warnAt", -5));
    expect(rt.pick("block", "warnAt")).toBe("45");
    expect(backgroundsOf(rt.render())).toContain(roleBg("warning"));
  });

  test("a step that would drop errorAt below warnAt is refused, naming both", async () => {
    const rt = thresholdBar(BLOCK_ONLY, 10);
    configurePlacement(rt.ctx, SID, "default", "block");
    // 80 → 50 in six clicks: equal thresholds are a hard edge, and allowed.
    for (let i = 0; i < 6; i++)
      await rt.click(rt.stepper("block", "errorAt", -5));
    expect(rt.pick("block", "errorAt")).toBe("50");
    const down = rt.stepper("block", "errorAt", -5);
    const reason =
      /refused — placement "block": "errorAt" \(45\) is below "warnAt" \(50\) — error at % must be at least warning at %/;
    await expect(rt.click(down)).rejects.toThrow(reason);
    expect(rt.pick("block", "errorAt")).toBe("50");
    // The reason is what the next render's strip shows.
    expect(lastClickError(rt.ctx.edits.view, SID)?.text ?? null).toMatch(
      reason,
    );
    // The other way round is the same relation: warnAt may not climb past it.
    const up = rt.stepper("block", "warnAt", 5);
    await expect(rt.click(up)).rejects.toThrow(
      /"errorAt" \(50\) is below "warnAt" \(55\)/,
    );
    expect(rt.pick("block", "warnAt")).toBeNull();
  });

  test("a set-state batch holding a descending pair is refused whole", async () => {
    const rt = thresholdBar(BLOCK_ONLY, 10);
    // A placement's draft is written inside an edit.
    arrange(rt.ctx, SID);
    const warn = placementSettingKey(bare("block"), "warnAt");
    const error = placementSettingKey(bare("block"), "errorAt");
    const setState = CLICK_VERBS.get("set-state")!;
    const ctx = { ...rt.ctx, configFor: () => load(BLOCK_ONLY) };
    expect(() => setState(`${SID}/${warn}/70/${error}/60`, ctx)).toThrow(
      /"errorAt" \(60\) is below "warnAt" \(70\)/,
    );
    expect(rt.pick("block", "warnAt")).toBeNull();
    // Raising both together is one write that stands.
    await setState(`${SID}/${warn}/85/${error}/90`, ctx);
    expect(rt.pick("block", "warnAt")).toBe("85");
    expect(rt.pick("block", "errorAt")).toBe("90");
  });
});

describe("a stride wider than 1 reaches both ends", () => {
  test("a step past a bound stops on it; only a step from the bound wraps", async () => {
    const rt = thresholdBar(withRoot("{ v: [ { h: ['session'] } ] }"), 0);
    configurePlacement(rt.ctx, SID, "default", "session");
    const budget = placementSettingKey(bare("session"), "budget");
    rt.ctx.sessionState.set(SID, budget, "9998");
    await rt.click(rt.stepper("session", "budget", 5));
    expect(rt.pick("session", "budget")).toBe("10000");
    await rt.click(rt.stepper("session", "budget", 5));
    expect(rt.pick("session", "budget")).toBe("0");
    rt.ctx.sessionState.set(SID, budget, "3");
    await rt.click(rt.stepper("session", "budget", -5));
    expect(rt.pick("session", "budget")).toBe("0");
    await rt.click(rt.stepper("session", "budget", -5));
    expect(rt.pick("session", "budget")).toBe("10000");
  });
});

describe("the loader holds the file to the same order", () => {
  test("an atLeast cycle fails to load, once", () => {
    const src = `{
      segments: {
        gauge: {
          template: '{{ .settings.low }}{{ .settings.high }}',
          settings: {
            low: { label: 'low', domain: { min: 0, max: 9, atLeast: 'high' }, default: 5 },
            high: { label: 'high', domain: { min: 0, max: 9, atLeast: 'low' }, default: 5 },
          },
        },
      },
      root: { v: [ { h: ['gauge'] } ] },
    }`;
    let message = "";
    try {
      load(src);
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toMatch(
      /segments\.gauge\.settings\.high: atLeast closes a cycle \(high ≥ low ≥ high\)/,
    );
    expect(message.match(/closes a cycle/g)).toHaveLength(1);
  });

  test("defaults out of order are reported at the declaration only, not per placement", () => {
    const src = `{
      segments: {
        gauge: {
          template: '{{ .settings.low }}{{ .settings.high }}',
          settings: {
            low: { label: 'low', domain: { min: 0, max: 9 }, default: 5 },
            high: { label: 'high', domain: { min: 0, max: 9, atLeast: 'low' }, default: 2 },
          },
        },
      },
      root: { v: [ { h: ['gauge'] } ] },
    }`;
    let message = "";
    try {
      load(src);
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message.match(/is below "low"/g)).toHaveLength(1);
  });

  test("a template reading an undeclared threshold name names no variable", () => {
    const src = `{ segments: { mine: { template: '{{ .burn.eta.warnMinutes }}' } } }`;
    expect(() => load(src)).toThrow(
      /Template references unknown variable "\.burn\.eta\.warnMinutes"/,
    );
  });

  test("a placement whose thresholds descend fails to load", () => {
    expect(() =>
      load(
        withRoot(
          "{ v: [ { h: [ { seg: 'block', settings: { warnAt: 60, errorAt: 55 } } ] } ] }",
        ),
      ),
    ).toThrow(
      /placement "block" of segment "block": "errorAt" \(55\) is below "warnAt" \(60\)/,
    );
  });

  test("burnrate's minutes run the other way: errorWithin may not pass warnWithin", () => {
    expect(() =>
      load(
        withRoot(
          "{ v: [ { h: [ { seg: 'burnrate', settings: { errorWithin: 90 } } ] } ] }",
        ),
      ),
    ).toThrow(/"warnWithin" \(60\) is below "errorWithin" \(90\)/);
  });

  test("atLeast must name another range setting of the segment", () => {
    const src = `{
      segments: {
        gauge: {
          template: '{{ .settings.low }}',
          settings: {
            low: { label: 'low', domain: { min: 0, max: 9, atLeast: 'high' }, default: 1 },
            flag: { label: 'flag', domain: 'bool', default: true },
          },
        },
      },
      root: { v: [ { h: ['gauge'] } ] },
    }`;
    expect(() => load(src)).toThrow(
      /segments\.gauge\.settings\.low: atLeast "high" must name another setting of this segment \(its range settings: none\)/,
    );
  });

  test("atLeast naming a setting that is no range says so", () => {
    const src = `{
      segments: {
        gauge: {
          template: '{{ .settings.low }}',
          settings: {
            low: { label: 'low', domain: { min: 0, max: 9, atLeast: 'flag' }, default: 1 },
            flag: { label: 'flag', domain: 'bool', default: true },
          },
        },
      },
      root: { v: [ { h: ['gauge'] } ] },
    }`;
    expect(() => load(src)).toThrow(
      /segments\.gauge\.settings\.low: atLeast "flag" names a setting that is not a range \(its range settings: none\)/,
    );
  });

  test("defaults that do not stand together fail to load", () => {
    const src = `{
      segments: {
        gauge: {
          template: '{{ .settings.low }}{{ .settings.high }}',
          settings: {
            low: { label: 'low', domain: { min: 0, max: 9 }, default: 5 },
            high: { label: 'high', domain: { min: 0, max: 9, atLeast: 'low' }, default: 2 },
          },
        },
      },
      root: { v: [ { h: ['gauge'] } ] },
    }`;
    expect(() => load(src)).toThrow(
      /segments\.gauge\.settings\.high: the defaults do not stand together: "high" \(2\) is below "low" \(5\)/,
    );
  });

  test("a range's step is a whole number of at least 1", () => {
    const src = `{
      segments: {
        gauge: {
          template: '{{ .settings.n }}',
          settings: { n: { label: 'n', domain: { min: 0, max: 9, step: 0 }, default: 1 } },
        },
      },
      root: { v: [ { h: ['gauge'] } ] },
    }`;
    expect(() => load(src)).toThrow(/a whole step ≥ 1/);
  });

  test("a threshold variable name is an ordinary variable now", () => {
    const src = `{ variables: { 'block.budget.warningThreshold': { kind: 'literal', value: 70 } } }`;
    expect(() => load(src)).not.toThrow();
  });
});

test("persisted thresholds fall back together after a hand edit and recover on correction", () => {
  const { config } = thresholdBar(BLOCK_ONLY, 10);
  const store = new SessionState();
  store.take(SID, null, null);
  const warn = placementSettingKey(bare("block"), "warnAt"),
    error = placementSettingKey(bare("block"), "errorAt");
  const read = placementReader(config, store);
  // The session's own file holds them at their address.
  const file = (high: string) =>
    JSON.stringify({
      placements: { block: { block: { warnAt: 75, errorAt: Number(high) } } },
    });
  store.configured(SID, file("55"));
  expect(read.get(SID, warn)).toBeNull();
  expect(read.get(SID, error)).toBeNull();
  expect(read.problems(SID).join(" ")).toContain('is below "warnAt"');
  store.configured(SID, file("80"));
  expect(read.get(SID, warn)).toBe("75");
  expect(read.problems(SID)).toEqual([]);
});
