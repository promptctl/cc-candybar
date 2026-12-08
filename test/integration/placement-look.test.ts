// [LAW:verifiable-goals] candybar-generated-hues-uu2p.h5m — every look a
// deal can leave is an ordinary setting, driven through the real loader, the
// real render, and clicks through the real daemon verbs over a real file.
//
//   - Every placement has `variation` and `shade` beside `theme` and
//     `effect`: `bar` (follow the bar's) or one of the bar's own names. A
//     placement's own value decorates it as the bar would under that value,
//     and nothing beside it moves.
//   - A placement's `seams` give the shape of each seam it leads, keyed by its
//     right neighbour's id — so a seam is the pair it joins, and a segment
//     between them showing or hiding never hands one pair's shape to another.
//   - Configure mode picks a placement's variation, and save writes it.

import { RichText, Style } from "@promptctl/rich-js";
import { textOf, plainOf, type Frame } from "../../src/render/frame";
import {
  barSeams,
  drawStripCells,
  privateGlyphsIn,
} from "../../src/render/strip";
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
  type SeamShape,
} from "../../src/themes/policy";
import { settingsOf } from "../../src/config/dsl-types";
import { buildRig } from "../helpers/rig";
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
    const declared = settingsOf({ template: "x" });
    expect(declared.variation).toEqual({
      label: "variation",
      domain: [FOLLOW_BAR, ...VARIATION_NAMES],
      default: FOLLOW_BAR,
    });
    expect(declared.shade).toEqual({
      label: "shade",
      domain: [FOLLOW_BAR, ...SHADE_NAMES],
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
const seamOf = (endcaps: Endcaps): string => {
  const cells = [cell("AAA", "#101010"), cell("BBB", "#202020")];
  const { lines } = drawStripCells(cells, barSeams(cells), {
    ...STRIP,
    endcaps,
  });
  return privateGlyphsIn(between(plainOf(lines.flat()), "AAA", "BBB"));
};

describe("a placement's seams are keyed by the pair they join", () => {
  const BAR = { endcaps: "powerline" } as const;
  const SEAM = "flame";

  test("the two shapes are told apart by their glyphs", () => {
    expect(seamOf(SEAM)).not.toBe("");
    expect(seamOf(SEAM)).not.toBe(seamOf(BAR.endcaps));
  });

  test("a seam wears its pair's shape only while that pair stands side by side", () => {
    const seamed = `{ seg: 'a', seams: { b: '${SEAM}' } }`;
    const hidden = lookBar(
      configWith(`${seamed}, { seg: 'x', when: '{{ eq 1 2 }}' }, 'b'`),
    );
    const hiddenText = textOf(hidden.render(BAR));
    expect(privateGlyphsIn(between(hiddenText, "AAA", "BBB"))).toBe(
      seamOf(SEAM),
    );
    // With `x` shown, neither of its seams is the pair `a` keeps.
    const shown = lookBar(configWith(`${seamed}, 'x', 'b'`));
    const shownText = textOf(shown.render(BAR));
    expect(privateGlyphsIn(between(shownText, "AAA", "XXX"))).toBe(
      seamOf(BAR.endcaps),
    );
    expect(privateGlyphsIn(between(shownText, "XXX", "BBB"))).toBe(
      seamOf(BAR.endcaps),
    );
  });

  test("a seam's `bar` and a seam no entry names both follow the bar's endcaps", () => {
    for (const seams of ["{ b: 'bar' }", "{ nobody: 'flame' }"]) {
      const rt = lookBar(configWith(`{ seg: 'a', seams: ${seams} }, 'b'`));
      for (const endcaps of ["powerline", "capsule"] as const) {
        const text = textOf(rt.render({ endcaps }));
        expect(privateGlyphsIn(between(text, "AAA", "BBB"))).toBe(
          seamOf(endcaps),
        );
      }
    }
  });

  test("a seam the row wraps at draws its own caps on both lines", () => {
    const cells = [cell("AAAAAAAA", "#101010"), cell("BBBBBBBB", "#202020")];
    const seams: readonly SeamShape[] = [SEAM];
    const { lines } = drawStripCells(cells, seams, {
      ...STRIP,
      endcaps: "powerline",
      wrap: true,
      width: 14,
    });
    expect(lines).toHaveLength(2);
    const [first, second] = lines.map(plainOf);
    // A lone cell in `endcaps` draws exactly that shape's lead and tail.
    const capsOf = (endcaps: Endcaps) => {
      const lone = [cell("AAAAAAAA", "#101010")];
      const drawn = plainOf(
        drawStripCells(lone, [], { ...STRIP, endcaps }).lines.flat(),
      );
      return {
        lead: drawn.slice(0, drawn.indexOf("A")),
        tail: drawn.slice(drawn.lastIndexOf("A") + 1),
      };
    };
    const seam = capsOf(SEAM);
    const bar = capsOf("powerline");
    expect(seam.tail).not.toBe(bar.tail);
    // The row's own ends are the bar's; the broken seam's halves are its own.
    expect(first!.startsWith(bar.lead)).toBe(true);
    expect(first!.endsWith(seam.tail)).toBe(true);
    expect(second!.startsWith(seam.lead)).toBe(true);
    expect(second!.endsWith(bar.tail)).toBe(true);
  });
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

  test("a seam's shape outside the endcaps", () => {
    expect(
      refusal(configWith(`{ seg: 'a', seams: { b: 'zigzag' } }, 'b'`)),
    ).toContain(`a seam's shape must be one of "bar", "powerline"`);
  });
});

describe("configure mode picks a placement's variation", () => {
  test("a pick from its list recolours that placement, and save writes it", async () => {
    const src = configWith(`'a', 'b'`);
    durable.write(src);
    const rt = lookBar(src);
    configurePlacement(rt.ctx, SID, "default", "a");
    const key = placementDraftKey(
      { preset: "default", id: "a", segment: "a" },
      "variation",
    );
    const open = linkUrls(rt.render()).find((u) =>
      (menuTriggerOf(rt.config, effectsOf(u))?.member ?? "").endsWith(
        ".variation",
      ),
    );
    expect(open).toBeDefined();
    await rt.click(open!);
    const pick = linkUrls(rt.render()).find((u) =>
      effectsOf(u).some((e) => e.args[1] === key && e.args[2] === "duo"),
    );
    expect(pick).toBeDefined();
    await rt.click(pick!);
    expect(rt.ctx.edits.view.get(SID, key)).toBe("duo");

    await CLICK_VERBS.get(VERB_SAVE)!(`${SID}/user`, rt.ctx);
    expect(rt.ctx.edits.view.get(SID, key)).toBeNull();
    expect(durable.text()).toContain(
      `{ seg: "a", settings: { variation: "duo" } }`,
    );
  });
});
