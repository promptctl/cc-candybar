// A harmony hue (`primary-complement`, `primary-split-1`, `…-fan-…`) is a
// palette name rich-js's palette answers for whichever palette is asked. This
// repo adds no resolver of its own, so what it owns is that the bar asks the
// palette the session draws in: the theme it picked, under the style it
// picked, through `bg:` and `{{ color }}` alike. The expected colours come
// from rich-js directly, so the bar is never its own oracle.

import { resolveColorRef } from "@promptctl/rich-js";
import type { Frame } from "../../src/render/frame";
import { buildRig } from "../helpers/rig";
import { effectsUrl, VERB_SET_STATE } from "../../src/click/wire";
import { paletteForThemeName, transposedPalette } from "../../src/themes";
import { sessionIdOf } from "../../src/daemon/foundations/session-id";

const SID = sessionIdOf("s-harmony");
const THEMES = ["nord", "textual-dark"] as const;
const INVERTED = {
  hueShift: 0,
  chromaScale: 1,
  lightnessScale: -1,
  lightnessShift: 1,
};

// The truecolor background behind `marker`: the run that carries its text.
// Each row leads with the settings door, so a row's first background is the
// door's, never the segment's.
const bgOf = ({ rows }: Frame, marker: string): string => {
  const run = rows.flatMap(({ runs }) => runs).find(({ text }) => text.includes(marker));
  expect(run?.bg).toMatch(/^#/);
  return run!.bg!;
};

function harmonyBar(theme: string, role: string) {
  const rig = buildRig({
    source: `{
      globals: { palette: '${theme}' },
      styles: { none: {}, inverted: { lightnessScale: -1, lightnessShift: 1 } },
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
  const render = (): Frame => rig.draw({ payload: { session_id: SID } }).frame;
  const pickStyle = (style: string): Promise<void> =>
    rig.click(effectsUrl([{ verb: VERB_SET_STATE, args: [SID, "style", style] }]));
  return { ...rig, render, pickStyle };
}

describe("a harmony hue is drawn as the session's palette answers it", () => {
  const ROLES = [
    "primary-complement",
    "secondary-split-2-lighten-1",
    "accent-fan-120-4-3-muted",
  ];

  test.each(THEMES.flatMap((theme) => ROLES.map((role) => [theme, role] as const)))(
    "under %s, %s in bg: and in {{ color }} is the theme's own",
    (theme, role) => {
      const { render, dispose } = harmonyBar(theme, role);
      try {
        const frame = render();
        const expected = resolveColorRef(paletteForThemeName(theme), role).hex;
        expect(bgOf(frame, "◆ named")).toBe(expected);
        expect(bgOf(frame, "◇ computed")).toBe(expected);
      } finally {
        dispose();
      }
    },
  );

  test("switching theme moves the hue to the new theme's complement", () => {
    const drawn = THEMES.map((theme) => {
      const { render, dispose } = harmonyBar(theme, "primary-complement");
      try {
        return bgOf(render(), "◆ named");
      } finally {
        dispose();
      }
    });
    expect(drawn[0]).not.toBe(drawn[1]);
  });

  test("a picked style draws the harmony hue of the transposed palette", async () => {
    const theme = "nord";
    const role = "primary-split-1";
    const { render, pickStyle, dispose } = harmonyBar(theme, role);
    try {
      await pickStyle("inverted");
      const styled = transposedPalette(paletteForThemeName(theme), INVERTED);
      const expected = resolveColorRef(styled, role).hex;
      expect(expected).not.toBe(resolveColorRef(paletteForThemeName(theme), role).hex);
      expect(bgOf(render(), "◆ named")).toBe(expected);
      expect(bgOf(render(), "◇ computed")).toBe(expected);
    } finally {
      dispose();
    }
  });
});
