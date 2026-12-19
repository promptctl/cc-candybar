import { DISCLOSURE_OPEN } from "../../src/config/disclosure";
import { debugTools } from "../../src/config/debug-segments";
import {
  ANIMATION_KEY,
  DEBUG_KEY,
  PREVIEW_MULTIPLIER,
  PREVIEW_SEGMENTS,
  debugSampleName,
  isDebugSample,
} from "../../src/config/reserved-names";
import { segmentsUnder } from "../../src/dsl/render";
import { blockLabel } from "../../src/render/layout-preview";
import { buildRig, DEFAULT_DSL_CONFIG } from "../helpers/rig";

test("a closed Debug suppresses stale children restored by navigation", () => {
  const opened = new Set([ANIMATION_KEY, PREVIEW_SEGMENTS, PREVIEW_MULTIPLIER]);
  const tools = () =>
    debugTools((key) => (opened.has(key) ? DISCLOSURE_OPEN : null));
  expect(tools()).toEqual({ open: false, animation: false, samples: "off" });
  opened.add(DEBUG_KEY);
  expect(tools()).toEqual({ open: true, animation: true, samples: "both" });
});

test.each([
  ["off", 0, 0],
  ["add", 16, 16],
  ["multiply", 6, 3],
  ["both", 70, 67],
] as const)(
  "the %s compile places exactly the requested cells after each preset's content",
  (choice, normal, compact) => {
    const r = buildRig({
      base: DEFAULT_DSL_CONFIG,
      source: `{
      segments: { previewProbe: { template: '{{ layoutPreview }}' } },
      root: { h: ['directory', 'previewProbe'] },
      presets: { compact: { root: 'model' } },
    }`,
      samples: choice,
    });
    try {
      const placed = (name: string) => {
        const root = r.compiled.roots.get(name);
        if (!root) throw new Error(`Missing layout for ${name}`);
        return segmentsUnder(root).map((node) => node.name);
      };
      const expected = (count: number) =>
        Array.from({ length: count }, (_, i) => debugSampleName(i));
      if (choice === "off")
        expect(Object.keys(r.compiled.segments).filter(isDebugSample)).toEqual(
          [],
        );
      for (const [preset, last, count] of [
        ["default", "previewProbe", normal],
        ["compact", "model", compact],
      ] as const) {
        const names = placed(preset);
        expect(names).toContain(last);
        expect(names.filter(isDebugSample)).toEqual(expected(count));
        expect(
          names.slice(names.indexOf(last) + 1).filter(isDebugSample),
        ).toHaveLength(count);
      }
      const { segments } = r.draw();
      expect([...segments.keys()].filter(isDebugSample)).toEqual(
        expected(normal),
      );
      const preview = segments
        .get("previewProbe")
        ?.map((cell) => cell.plain)
        .join("\n");
      expect(preview).toContain(
        ["previewProbe", ...expected(normal)]
          .map((name) => " " + blockLabel(name) + " ")
          .join(""),
      );
    } finally {
      r.dispose();
    }
  },
);
