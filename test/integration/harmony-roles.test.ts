// A harmony hue (`primary-complement`, `primary-split-1`, `…-fan-…`) is a
// palette name rich-js's palette answers for whichever palette is asked. This
// repo adds no resolver of its own, so what it owns is that the bar asks the
// palette the session draws in: the theme it picked, under the style it
// picked, through `bg:` and `{{ color }}` alike, and that a name rich-js
// refuses reaches the ⚠ with rich-js's reason. The expected colours come from
// rich-js directly, so the bar is never its own oracle. What the formulas
// answer (distinct fan hues, grey, contrast, gamut) is rich-js's to test, in
// its `test/themes/harmony.test.ts`.

import {
  adjustPalette,
  getThemePalette,
  resolveColorRef,
  type ColorAdjustment,
  type Palette,
} from "@promptctl/rich-js";
import { plainOf, type Frame } from "../../src/render/frame";
import { buildRig } from "../helpers/rig";
import { runUnder } from "../helpers/frame";
import { effectsUrl, VERB_SET_STATE } from "../../src/click/wire";
import { sessionIdOf } from "../../src/daemon/foundations/session-id";

const SID = sessionIdOf("s-harmony");
const THEMES = ["nord", "textual-dark"] as const;
// [LAW:one-source-of-truth] The style the config declares and the adjustment
// the expected colour is built from are this one object.
const INVERTED: ColorAdjustment = {
  hueShift: 0,
  chromaScale: 1,
  lightnessScale: -1,
  lightnessShift: 1,
};

const themePalette = (theme: string): Palette => {
  const palette = getThemePalette(theme);
  if (palette === null) throw new Error(`rich-js has no theme "${theme}"`);
  return palette;
};

// The truecolor background under `marker`'s first character. Each row leads
// with the settings door, so a row's first background is the door's, never the
// segment's.
const bgOf = (frame: Frame, marker: string): string => {
  const bg = runUnder(frame, marker)?.bg;
  if (bg?.startsWith("#") !== true) {
    const drawn = frame.rows.map(({ runs }) => plainOf(runs)).join("\n");
    throw new Error(
      `no truecolor background under "${marker}" (got ${bg}); the frame drew:\n${drawn}`,
    );
  }
  return bg;
};

function harmonyBar(role: string) {
  const rig = buildRig({
    source: `{
      globals: { palette: '${THEMES[0]}' },
      styles: { inverted: ${JSON.stringify(INVERTED)} },
      segments: {
        named: { template: ' ◆ named ', bg: '${role}' },
        computed: { template: ' ◇ computed ', bg: '{{ color "${role}" }}' },
      },
      root: { v: ['named', 'computed'] },
    }`,
    label: "<harmony>",
    palettes: new Set(THEMES),
    sessionId: SID,
  });
  const draw = () => rig.draw({ payload: { session_id: SID } });
  const pick = (key: "theme" | "style", value: string): Promise<void> =>
    rig.click(effectsUrl([{ verb: VERB_SET_STATE, args: [SID, key, value] }]));
  return { ...rig, draw, pick };
}

// Both segments of one frame wear `expected`: the role in `bg:` and through `{{ color }}`.
const expectBoth = (frame: Frame, expected: string): void => {
  expect(bgOf(frame, "◆ named")).toBe(expected);
  expect(bgOf(frame, "◇ computed")).toBe(expected);
};

describe("a harmony hue is drawn as the session's palette answers it", () => {
  const ROLES = [
    "primary-complement",
    "secondary-split-2-lighten-1",
    "accent-fan-120-4-3-muted",
  ];

  test.each(ROLES)(
    "under the config's theme, %s in bg: and in {{ color }} is the theme's own",
    (role) => {
      const { draw, dispose } = harmonyBar(role);
      try {
        expectBoth(
          draw().frame,
          resolveColorRef(themePalette(THEMES[0]), role).hex,
        );
      } finally {
        dispose();
      }
    },
  );

  test("a theme click moves the hue to the new theme's answer", async () => {
    const role = "primary-split-1";
    const [from, to] = THEMES.map(
      (theme) => resolveColorRef(themePalette(theme), role).hex,
    );
    expect(to).not.toBe(from);
    const { draw, pick, dispose } = harmonyBar(role);
    try {
      expectBoth(draw().frame, from!);
      await pick("theme", THEMES[1]);
      expectBoth(draw().frame, to!);
    } finally {
      dispose();
    }
  });

  test("a style pick draws the harmony hue of the restyled palette", async () => {
    const role = "primary-split-1";
    const plain = resolveColorRef(themePalette(THEMES[0]), role).hex;
    const styled = resolveColorRef(
      adjustPalette(themePalette(THEMES[0]), INVERTED),
      role,
    ).hex;
    expect(styled).not.toBe(plain);
    const { draw, pick, dispose } = harmonyBar(role);
    try {
      await pick("style", "inverted");
      expectBoth(draw().frame, styled);
    } finally {
      dispose();
    }
  });

  test("a harmony name rich-js refuses is each segment's warning, with the rule it broke", () => {
    const { draw, dispose } = harmonyBar("primary-split-3");
    try {
      const { frame, warnings } = draw();
      const drawn = plainOf(frame.rows.flatMap(({ runs }) => runs));
      const refusal = expect.stringMatching(
        /color reference "primary-split-3" did not resolve.*as a harmony name: "split-3" is not a harmony hue/,
      );
      for (const [placement, marker] of [
        ["named", "◆ named"],
        ["computed", "◇ computed"],
      ] as const) {
        expect(drawn).not.toContain(marker);
        expect(warnings).toContainEqual(
          expect.objectContaining({
            kind: "segment",
            placement,
            message: refusal,
          }),
        );
      }
    } finally {
      dispose();
    }
  });
});
