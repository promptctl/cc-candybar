import { linksOf } from "../../src/click/read";
import { placementOfKeyScope } from "../../src/config/placement-identity";
import { textOf, type Frame } from "../../src/render/frame";
import { bodyOf, type FittedRun } from "../../src/render/part";
import {
  debugSampleLabel,
  debugSampleName,
  isDebugSample,
} from "../../src/config/debug-segments";
import { EDIT_MODE_ARRANGE } from "../../src/config/loader/edit-mode";
import { DISCLOSURE_OPEN } from "../../src/config/disclosure";
import { EDIT_LIVE_KEY } from "../../src/config/edit-chrome";
import {
  EDIT_MODE_KEY,
  LOOK_PREVIEW,
  PREVIEW_PICK,
  PREVIEW_RATE,
} from "../../src/config/reserved-names";
import type { CompiledNode } from "../../src/dsl/node-registry";
import { blockLabel } from "../../src/render/layout-preview";
import { instantOf } from "../../src/utils/instant";
import { durableConfig } from "../helpers/durable-config";
import { buildRig, DEFAULT_DSL_CONFIG } from "../helpers/rig";
import {
  settingsMenuRig,
  showTab,
  SID,
  TWO_SEGMENT_ROOT,
} from "../helpers/settings-menu-rig";

const link = (frame: Frame, label: string) => {
  const found = linksOf(frame).find(({ text }) => text.includes(label));
  if (!found) throw new Error(`Cannot click "${label}" in ${textOf(frame)}`);
  return found.url;
};

const isSampleRun = (run: FittedRun): boolean => {
  const key = bodyOf(run);
  const placement = key === undefined ? undefined : placementOfKeyScope(key);
  return placement !== undefined && isDebugSample(placement.segment);
};

const sampleRuns = (frame: Frame) =>
  frame.rows
    .filter((row) => row.kind === "bar")
    .flatMap((row) => row.runs)
    .filter(isSampleRun);

const sampleCount = (frame: Frame) =>
  new Set(sampleRuns(frame).map(bodyOf)).size;

function* segmentsIn(root: CompiledNode): Iterable<string> {
  if (root.kind === "container") {
    for (const child of root.children) yield* segmentsIn(child);
  } else {
    yield root.name;
    if (root.opens !== undefined) yield* segmentsIn(root.opens.body);
  }
}

test.each([42, 160])(
  "􀅴 swaps the open menu for About and restores the previous tab at %i columns",
  async (width) => {
    const r = settingsMenuRig(TWO_SEGMENT_ROOT, undefined, width);
    const click = (label: string) => r.click(link(r.render(), label));
    try {
      expect(textOf(r.render())).not.toContain("􀅴");
      await click("🍫");
      expect(textOf(r.render())).toContain("✖ 􀅴");
      await showTab(r, "config");
      expect(textOf(r.render())).toContain("padding");
      await click("􀅴");
      const about = textOf(r.render());
      expect(about).toContain("About · Candybar");
      expect(about).toContain("native statusline");
      expect(about).not.toMatch(/padding|arrange|session/);
      await click("Debug");
      expect(textOf(r.render())).toContain("Animation ▸");
      expect(textOf(r.render())).not.toContain("Animations need");
      await click("Animation");
      expect(textOf(r.render())).toContain("Animations need");
      await click("􀅴");
      expect(textOf(r.render())).toContain("padding");
      await click("􀅴");
      expect(textOf(r.render())).not.toContain("Animations need");
      await click("✖");
      expect(textOf(r.render())).not.toContain("􀅴");
      await click("🍫");
      expect(textOf(r.render())).toContain("arrange");
    } finally {
      r.dispose();
    }
  },
);

test("the multiplier follows the current visible content count", async () => {
  const r = settingsMenuRig(`{
    variables: { demoFlag: { kind: 'state', key: 'demoFlag', default: 'closed' } },
    actions: { flip: { set: 'demoFlag', cycle: ['closed', 'open'] } },
    segments: {
      flagButton: { template: '{{ action "flip" "Toggle extra" }}' },
      extra: { template: 'Extra', when: '{{ eq .demoFlag "open" }}' },
      inside: { template: 'Inside the group' },
      deepest: { template: 'Inside the nested group' },
    },
    root: { h: [
      'directory', 'model', 'flagButton',
      { kind: 'group', name: 'outer', label: 'Outer group', children: [
        'inside', 'extra',
        { kind: 'group', name: 'inner', label: 'Inner group', children: ['deepest'] },
      ] },
    ] },
  }`);
  const click = (label: string) => r.click(link(r.render(), label));
  const samples = () => sampleCount(r.render());
  try {
    for (const label of ["🍫", "􀅴", "Debug", "x4"]) await click(label);
    expect(samples()).toBe(9);
    await click("Outer group");
    expect(samples()).toBe(12);
    await click("Inner group");
    expect(samples()).toBe(15);
    await click("+16");
    expect(samples()).toBe(79);
    await click("Toggle extra");
    expect(samples()).toBe(82);
    await click("Outer group");
    expect(samples()).toBe(73);
  } finally {
    r.dispose();
  }
});

test("Arrange counts name labels as their content placements", async () => {
  const r = settingsMenuRig(TWO_SEGMENT_ROOT);
  const click = (label: string) => r.click(link(r.render(), label));
  try {
    for (const label of ["🍫", "􀅴", "Debug", "x4"]) await click(label);
    r.sessionState.set(SID, EDIT_MODE_KEY, EDIT_MODE_ARRANGE);
    expect(textOf(r.render())).toContain("☐ Live View");
    expect(sampleCount(r.render())).toBe(6);
    r.sessionState.set(SID, EDIT_LIVE_KEY, DISCLOSURE_OPEN);
    expect(textOf(r.render())).toContain("☑ Live View");
    expect(sampleCount(r.render())).toBe(6);
  } finally {
    r.dispose();
  }
});

test("x4 follows a gate that reads this frame's effect rule", async () => {
  const r = buildRig({
    base: DEFAULT_DSL_CONFIG,
    source: `{
      variables: { second: { kind: 'time', layout: '05' } },
      globals: { effect: '{{ if eq .second "01" }}sparkle{{ else }}pulse{{ end }}' },
      segments: {
        steady: { template: 'Steady' },
        sparkleOnly: { when: '{{ eq .effect.effective "sparkle" }}', template: 'Extra content' },
      },
      root: { h: ['steady', 'sparkleOnly'] },
    }`,
  });
  const start = Date.parse("2025-01-01T00:00:00Z");
  const at = (seconds: number) => instantOf(new Date(start + seconds * 1000));
  try {
    for (const label of ["🍫", "􀅴", "Debug", "x4"])
      await r.click(link(r.draw({ at: at(0) }).frame, label));

    for (const [second, content] of [
      [0, 1],
      [1, 2],
      [2, 1],
    ] as const) {
      const { segments } = r.draw({ at: at(second) });
      expect(segments.has("sparkleOnly")).toBe(content === 2);
      expect([...segments.keys()].filter(isDebugSample)).toHaveLength(
        3 * content,
      );
    }
  } finally {
    r.dispose();
  }
});

test("the compiled preset has no samples by default and its preview uses the drawn sample layout", async () => {
  const r = buildRig({
    base: DEFAULT_DSL_CONFIG,
    source: `{
      segments: { previewProbe: { template: '{{ layoutPreview }}' } },
      root: { h: ['directory', 'previewProbe'] },
    }`,
  });
  const draw = () => r.draw({ opts: { width: 400 } });
  const click = (label: string) => r.click(link(draw().frame, label));
  const preview = (drawn: ReturnType<typeof draw>) =>
    drawn.segments
      .get("previewProbe")!
      .map((cell) => cell.plain)
      .join("\n");
  try {
    const base = draw();
    const originalPreview = preview(base);
    const compiledNames = [...r.compiled.roots.values()].flatMap((root) => [
      ...segmentsIn(root),
    ]);
    expect(compiledNames).toContain("previewProbe");
    expect(compiledNames.filter(isDebugSample)).toEqual([]);

    for (const label of ["🍫", "􀅴", "Debug", "+16"]) await click(label);
    const shown = draw();
    const names = [...shown.segments.keys()].filter(isDebugSample);
    expect(names).toEqual(
      Array.from({ length: 16 }, (_, i) => debugSampleName(i)),
    );
    expect(preview(shown)).toBe(
      originalPreview +
        names.map((name) => " " + blockLabel(name) + " ").join(""),
    );

    await click("Debug");
    const restored = draw();
    expect([...restored.segments.keys()].filter(isDebugSample)).toEqual([]);
    expect(preview(restored)).toBe(originalPreview);
  } finally {
    r.dispose();
  }
});

test.each([42, 180])(
  "Segments adds temporary cells to the flow at %i columns, independently of Animation",
  async (width) => {
    const r = settingsMenuRig(TWO_SEGMENT_ROOT, undefined, width);
    const click = (label: string) => r.click(link(r.render(), label));
    const bar = () => r.render().rows.filter((row) => row.kind === "bar");
    try {
      await click("🍫");
      await click("􀅴");
      await click("Debug");
      const original = bar();
      expect(textOf(r.render())).toContain("Segments · +16  x4");
      const expectSamples = (count: number) => {
        const rows = bar();
        const samples = sampleRuns(r.render());
        expect(new Set(samples.map(bodyOf)).size).toBe(count);
        expect(samples.some((run) => run.link)).toBe(false);
        if (count > 0 && width === 180) {
          expect(rows[0]!.runs.some(isSampleRun)).toBe(true);
        }
      };
      await click("x4");
      expect(textOf(r.render())).toContain("[x4]");
      expectSamples(6);
      await click("+16");
      expectSamples(70);
      await click("x4");
      expectSamples(16);
      await click("+16");
      expectSamples(0);
      await click("+16");
      await click("x4");
      expectSamples(70);
      await click("Animation");
      expect(textOf(r.render())).toContain("[+16]  [x4]");
      await click("+16");
      await click("x4");
      expect(bar()).toEqual(original);
      expect(textOf(r.render())).toContain("Animation ▾");
      for (const [exit, ...back] of [
        ["Debug"],
        ["􀅴", "􀅴"],
        ["✖", "🍫", "􀅴"],
      ] as const) {
        await click("+16");
        await click(exit);
        expect(textOf(r.render())).not.toContain(debugSampleLabel(0));
        for (const label of back) await click(label);
        await click("Debug");
        expect(bar()).toEqual(original);
        expect(textOf(r.render())).toContain("Animation ▸");
      }
    } finally {
      r.dispose();
    }
  },
);

test("previewing a motion leaves a pending draft, its history and its file untouched", async () => {
  const durable = durableConfig("cc-candybar-preview-");
  const r = settingsMenuRig(TWO_SEGMENT_ROOT, durable);
  const draw = () =>
    r.render(undefined, undefined, { by: "feed", fps: 30, surface: "window" });
  const click = (label: string) => r.click(link(draw(), label));
  try {
    await click("🍫");
    await showTab(r, "config");
    await click("wrap");
    const draft = r.sessionState.picked(SID);
    expect(draft.size).toBeGreaterThan(0);
    const history = durable.history(SID);
    await click("􀅴");
    await click("Debug");
    expect(textOf(draw())).not.toMatch(/Shatter|Recoil|Scramble|¼×/);
    await click("+16");
    expect(textOf(draw())).toContain(debugSampleLabel(0));
    await click("Animation");
    expect(textOf(draw())).toContain("Shatter & Assemble");
    expect(textOf(draw())).not.toContain("Replay last");
    await click("¼×");
    expect(textOf(draw())).toContain("[¼×]");
    await click("Flash");
    expect(textOf(draw())).toContain("Debug ▾");
    expect(textOf(draw())).toContain(debugSampleLabel(0));
    await click("􀅴");
    expect(textOf(draw())).toContain("padding");
    await showTab(r, "look");
    await click("switch");
    await click("Shatter → Scramble");
    expect(textOf(draw())).not.toContain("􀅴");
    await click("🍫");
    await click("􀅴");
    await click("Debug");
    await click("Animation");
    expect(textOf(draw())).toContain("[¼×]");
    await click("½×");
    await click("Replay last");
    expect(textOf(draw())).toContain("[½×]");
    await click("Recoil");
    await click("Debug");
    expect(textOf(draw())).toContain("Debug ▸");
    expect(textOf(draw())).not.toContain("Recoil");
    await click("􀅴");
    expect(textOf(draw())).toContain("arrange");
    expect(r.sessionState.picked(SID)).toEqual(draft);
    expect(durable.history(SID)).toEqual(history);
    expect(durable.text()).toBe(TWO_SEGMENT_ROOT);
    const saved = JSON.stringify(r.sessionState.drain());
    for (const key of [PREVIEW_PICK, PREVIEW_RATE, LOOK_PREVIEW])
      expect(saved).not.toContain(key);
  } finally {
    r.dispose();
    durable.dispose();
  }
});
