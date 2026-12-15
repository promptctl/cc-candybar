// [LAW:verifiable-goals] candybar-generated-hues-uu2p.h5m — every look a
// deal can leave is an ordinary setting, driven through the real loader, the
// real render, and clicks through the real daemon verbs over a real file.
//
//   - Every placement has `variation` and `shade` beside `theme` and
//     `effect`: `bar` (follow the bar's) or one of the bar's own names. A
//     placement's own value decorates it as the bar would under that value,
//     and nothing beside it moves.
//   - Configure mode picks a placement's variation, and save writes it.

import { RichText, Style } from "@promptctl/rich-js";
import { textOf, plainOf, type Frame } from "../../src/render/frame";
import { drawPlacedCells, drawStripCells } from "../../src/render/strip";
import { resolvedStyle } from "../../src/render/rich-theme.js";
import { selectionFor } from "../../scripts/lib/draw-fixtures/selection";
import { parseAndValidate } from "../../scripts/lib/draw-fixtures/parse-and-validate";
import { SessionState } from "../../src/renderer/session-state";
import {
  FOLLOW_BAR,
  SHADE_NAMES,
  VARIATION_NAMES,
  listResolvablePaletteNames,
  type Endcaps,
} from "../../src/themes/policy";
import { settingsOf } from "../../src/config/dsl-types";
import { buildRig, EMPTY_DEFAULT } from "../helpers/rig";
import { configurePlacement } from "../helpers/configure";
import {
  clickUrl,
  effectsOf,
  menuTriggerOf,
  CLICK_VERBS,
  onLanded,
} from "../helpers/click";
import { linkUrls } from "../helpers/frame";
import { VERB_SAVE } from "../../src/click/wire";
import { type VerbContext } from "../../src/renderer/verbs";
import { placementDraftKey } from "../../src/config/edit-chrome";
import { durableConfig, type DurableConfig } from "../helpers/durable-config";
import { sessionIdOf } from "../../src/daemon/foundations/session-id";
import type { DrawSelection } from "../../src/dsl/render";

const ALLOWED = new Set(listResolvablePaletteNames());
const SID = sessionIdOf("s1");

let durable: DurableConfig;
beforeEach(() => {
  durable = durableConfig("cc-candybar-placement-look-");
});
afterEach(() => {
  durable.dispose();
});

// A row of `placements` over three segments drawing their own names.
const configWith = (placements: string): string => `{
  segments: {
    a: { template: 'AAA' },
    x: { template: 'XXX' },
    b: { template: 'BBB' },
  },
  root: { v: [{ h: [${placements}] }] },
}`;

// The bar's look a render draws under: its decor is the session's
// selection, its endcaps the strip's.
type Over = Partial<Pick<DrawSelection, "variation" | "shade">> & {
  readonly endcaps?: Endcaps;
};

function lookBar(src: string) {
  const sessionState = new SessionState();
  durable.seedOrigin(sessionState, SID);
  const rig = buildRig({
    source: src,
    sessionId: SID,
    sessionState,
    history: durable.historyFor,
    host: durable.host,
  });
  let segments: ReadonlyMap<string, readonly RichText[]> = new Map();
  const render = ({ endcaps = "powerline", ...decor }: Over = {}): Frame => {
    const drawn = rig.draw({
      opts: { width: 200, endcaps },
      selection: selectionFor(rig.config, decor),
    });
    segments = drawn.segments;
    return drawn.frame;
  };
  const bgOf = (id: string): string => {
    const cell = segments.get(id)?.[0];
    if (cell === undefined) throw new Error(`placement "${id}" did not render`);
    return resolvedStyle(cell.style).bgcolor!.value!.hex;
  };
  let current = rig.config;
  const ctx: VerbContext = { ...rig.ctx, configFor: () => current };
  onLanded(ctx, () => {
    current = parseAndValidate("<reloaded>", durable.text()!, ALLOWED);
  });
  const click = (url: string): Promise<void> => clickUrl(url, ctx);
  return { ...rig, render, bgOf, click, ctx };
}

describe("the look settings every placement has", () => {
  test("`variation` and `shade` follow the bar by default, over the bar's own names", () => {
    const declared = settingsOf({}, EMPTY_DEFAULT.styles);
    expect(declared.variation).toEqual({
      label: "variation",
      domain: { kind: "words", words: [FOLLOW_BAR, ...VARIATION_NAMES] },
      default: FOLLOW_BAR,
    });
    expect(declared.shade).toEqual({
      label: "shade",
      domain: { kind: "words", words: [FOLLOW_BAR, ...SHADE_NAMES] },
      default: FOLLOW_BAR,
    });
    expect(VARIATION_NAMES).not.toContain(FOLLOW_BAR);
    expect(SHADE_NAMES).not.toContain(FOLLOW_BAR);
  });
});

describe("a placement's variation and shade decorate that placement alone", () => {
  // The bar under its default look, and under the look `a` pins.
  const BAR = { variation: "accent", shade: "middle" } as const;

  test.each([
    ["variation", VARIATION_NAMES],
    ["shade", SHADE_NAMES],
  ] as const)(
    "a placement's own %s wears what the bar would wear there under it",
    (setting, names) => {
      const plain = lookBar(configWith(`'a', 'b'`));
      plain.render(BAR);
      const moved = names.filter((value) => {
        const pinned = lookBar(
          configWith(`{ seg: 'a', settings: { ${setting}: '${value}' } }, 'b'`),
        );
        pinned.render(BAR);
        const whole = lookBar(configWith(`'a', 'b'`));
        whole.render({ ...BAR, [setting]: value });
        // `a` wears what the whole bar gives it under the value, and its
        // neighbour stays as the bar draws it.
        expect(pinned.bgOf("a")).toBe(whole.bgOf("a"));
        expect(pinned.bgOf("b")).toBe(plain.bgOf("b"));
        return pinned.bgOf("a") !== plain.bgOf("a");
      });
      // Some value moves `a` off the bar's own colour, so the pin is seen.
      expect(moved.length).toBeGreaterThan(0);
    },
  );

  test("`bar` follows the bar's look as it moves", () => {
    const rt = lookBar(
      configWith(`{ seg: 'a', settings: { variation: 'bar', shade: 'bar' } }`),
    );
    const plain = lookBar(configWith(`'a'`));
    for (const over of [BAR, { variation: "duo", shade: "muted" }] as const) {
      rt.render(over);
      plain.render(over);
      expect(rt.bgOf("a")).toBe(plain.bgOf("a"));
    }
  });
});

// The text a two-cell row draws between its cells, in `endcaps`: the seam.
const between = (text: string, left: string, right: string): string =>
  text.slice(text.indexOf(left) + left.length, text.indexOf(right));
const cell = (text: string, bgcolor: string): RichText =>
  new RichText(text, { end: "", style: new Style({ bgcolor }) });
const STRIP = {
  colorCompatibility: "truecolor",
  wrap: false,
  width: 80,
  padding: 0,
} as const;
function endsOf(endcaps: Endcaps) {
  const line = plainOf(
    drawStripCells([cell("X", "#303030")], { ...STRIP, endcaps }).lines.flat(),
  );
  const [left, right] = line.split("X");
  return { left, right };
}

test("the wrench placement keeps its outgoing endcap across a hidden neighbour", () => {
  const a = "{seg:'a',settings:{rightEndcap:'flame'}}";
  const b = "{seg:'b',settings:{leftEndcap:'capsule'}}";
  const expected = endsOf("flame").right! + endsOf("capsule").left!;
  const hidden = lookBar(
    configWith(`${a}, {seg:'x',when:'{{ eq 1 2 }}'}, ${b}`),
  );
  expect(between(textOf(hidden.render()), "AAA", "BBB")).toBe(expected);
  const shown = textOf(lookBar(configWith(`${a}, 'x', ${b}`)).render());
  expect(between(shown, "AAA", "XXX")).toBe(
    endsOf("flame").right! + endsOf("powerline").left!,
  );
  expect(between(shown, "XXX", "BBB")).toBe(
    endsOf("powerline").right! + endsOf("capsule").left!,
  );
});

test("wrapping keeps both independently selected ends on each placement", () => {
  const cells = [cell("AAAAAAAA", "#404040"), cell("BBBBBBBB", "#303030")];
  const items = [
    { placement: { leftEndcap: "capsule", rightEndcap: "flame" } },
    { placement: { leftEndcap: "slant", rightEndcap: "plain" } },
  ] as const;
  const lines = drawPlacedCells(
    items.map((item, i) => ({ ...item, owner: cells[i]! })),
    { ...STRIP, width: 12, wrap: true, endcaps: "powerline" },
  ).lines.map(plainOf);
  expect(lines).toEqual([
    endsOf("capsule").left! + "AAAAAAAA" + endsOf("flame").right!,
    endsOf("slant").left! + "BBBBBBBB" + endsOf("plain").right!,
  ]);
});

describe("load errors", () => {
  const refusal = (src: string): string => {
    try {
      parseAndValidate("<test>", src, ALLOWED);
    } catch (e) {
      return (e as Error).message;
    }
    throw new Error("config loaded");
  };

  test("a placement's variation outside the domain", () => {
    expect(
      refusal(configWith(`{ seg: 'a', settings: { variation: 'nope' } }`)),
    ).toContain(`"variation"`);
  });

  test("a segment declaring `shade` itself", () => {
    expect(
      refusal(`{
        segments: { a: { template: 'x', settings: { shade: { label: 's', domain: 'bool', default: true } } } },
        root: { v: [{ h: ['a'] }] },
      }`),
    ).toContain(`setting "shade" is one every placement already has`);
  });

  test("an unknown left endcap", () => {
    expect(
      refusal(
        configWith(`{ seg: 'a', settings: { leftEndcap: 'zigzag' } }, 'b'`),
      ),
    ).toContain(`sets "leftEndcap" to "zigzag"`);
  });
});

describe("configure mode picks a placement's variation", () => {
  test.each([
    ["variation", "duo"],
    ["leftEndcap", "prism"],
    ["rightEndcap", "flame"],
  ])("save writes a %s pick from the wrench", async (setting, value) => {
    const src = configWith(`'a', 'b'`);
    durable.write(src);
    const rt = lookBar(src);
    configurePlacement(rt.ctx, SID, "default", "a");
    const key = placementDraftKey(
      { preset: "default", id: "a", segment: "a" },
      setting,
    );
    const open = linkUrls(rt.render()).find((u) =>
      (menuTriggerOf(rt.config, effectsOf(u))?.member ?? "").endsWith(
        "." + setting,
      ),
    );
    expect(open).toBeDefined();
    await rt.click(open!);
    const pick = linkUrls(rt.render()).find((u) =>
      effectsOf(u).some((e) => e.args[1] === key && e.args[2] === value),
    );
    expect(pick).toBeDefined();
    await rt.click(pick!);
    expect(rt.ctx.edits.view.get(SID, key)).toBe(value);

    await CLICK_VERBS.get(VERB_SAVE)!(`${SID}/user`, rt.ctx);
    expect(rt.ctx.edits.view.get(SID, key)).toBeNull();
    expect(durable.text()).toContain(
      `{ seg: "a", settings: { ${setting}: "${value}" } }`,
    );
  });
});
