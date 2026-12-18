import { ABOUT_BUTTON, debugSampleLabel } from "../../src/config/about-labels";
import { effectsOf, linksOf } from "../../src/click/read";
import { placementOfKeyScope } from "../../src/config/placement-identity";
import { textOf, type Frame } from "../../src/render/frame";
import { bodyOf, type FittedRun } from "../../src/render/part";
import { debugTools } from "../../src/config/debug-segments";
import { EDIT_MODE_ARRANGE } from "../../src/config/loader/edit-mode";
import { DISCLOSURE_OPEN } from "../../src/config/disclosure";
import { EDIT_LIVE_KEY } from "../../src/config/edit-chrome";
import {
  debugSampleName,
  isDebugSample,
  ANIMATION_KEY,
  DEBUG_KEY,
  PREVIEW_MULTIPLIER,
  PREVIEW_SEGMENTS,
  EDIT_MODE_KEY,
  LOOK_PREVIEW,
  PREVIEW_PICK,
  PREVIEW_RATE,
} from "../../src/config/reserved-names";
import { segmentsUnder } from "../../src/dsl/render";
import { blockLabel } from "../../src/render/layout-preview";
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

test.each([42, 160])(
  "About replaces the open menu and restores the previous tab at %i columns",
  async (width) => {
    const r = settingsMenuRig(TWO_SEGMENT_ROOT, undefined, width);
    const click = (label: string) => r.click(link(r.render(), label));
    try {
      expect(textOf(r.render())).not.toContain(ABOUT_BUTTON);
      await click("🍫");
      expect(textOf(r.render())).toContain(`✖ ${ABOUT_BUTTON}`);
      await showTab(r, "config");
      expect(textOf(r.render())).toContain("padding");
      await click(ABOUT_BUTTON);
      const about = textOf(r.render());
      expect(about).toContain("About · Candybar");
      expect(about).toContain("native statusline");
      expect(about).not.toMatch(/padding|arrange|session/);
      await click("Debug");
      expect(textOf(r.render())).toContain("Animation ▸");
      expect(textOf(r.render())).not.toContain("Animations need");
      await click("Animation");
      expect(textOf(r.render())).toContain("Animations need");
      await click(ABOUT_BUTTON);
      expect(textOf(r.render())).toContain("padding");
      await click(ABOUT_BUTTON);
      expect(textOf(r.render())).not.toContain("Animations need");
      await click("✖");
      expect(textOf(r.render())).not.toContain(ABOUT_BUTTON);
      await click("🍫");
      expect(textOf(r.render())).toContain("arrange");
    } finally {
      r.dispose();
    }
  },
);

test("x4 counts authored placements through hidden gates and closed groups", async () => {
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
    for (const label of ["🍫", ABOUT_BUTTON, "Debug", "x4"]) await click(label);
    expect(samples()).toBe(18);
    await click("Outer group");
    await click("Inner group");
    expect(textOf(r.render())).toContain("Inside the nested group");
    expect(samples()).toBe(18);
    await click("+16");
    expect(samples()).toBe(82);
    await click("Toggle extra");
    expect(samples()).toBe(82);
    await click("Outer group");
    expect(samples()).toBe(82);
  } finally {
    r.dispose();
  }
});

test("Arrange labels and live content use the same authored count", async () => {
  const r = settingsMenuRig(TWO_SEGMENT_ROOT);
  const click = (label: string) => r.click(link(r.render(), label));
  try {
    for (const label of ["🍫", ABOUT_BUTTON, "Debug", "x4"]) await click(label);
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

test.each([42, 180])(
  "Segments adds temporary cells to the flow at %i columns, independently of Animation",
  async (width) => {
    const r = settingsMenuRig(TWO_SEGMENT_ROOT, undefined, width);
    const click = (label: string) => r.click(link(r.render(), label));
    const bar = () => r.render().rows.filter((row) => row.kind === "bar");
    try {
      await click("🍫");
      await click(ABOUT_BUTTON);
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
        [ABOUT_BUTTON, ABOUT_BUTTON],
        ["✖", "🍫", ABOUT_BUTTON],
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

async function openDebug(r: ReturnType<typeof settingsMenuRig>) {
  for (const label of ["🍫", ABOUT_BUTTON, "Debug", "Animation"])
    await r.click(link(r.render(), label));
  return r.render();
}

test.each([
  ["Juiced", "juiced"],
  ["Tmux Pane", "tmux"],
  ["WebKit", "web"],
])(
  "selecting %s in the hint keeps Debug open on the new renderer",
  async (label, renderer) => {
    const r = settingsMenuRig(TWO_SEGMENT_ROOT);
    r.tmuxPane = "%1";
    r.displays = { attached: true, windowIssue: "" };
    try {
      const hint = await openDebug(r);
      expect(textOf(hint)).toContain(
        "Animations need Juiced, Tmux Pane or WebKit",
      );
      const pick = linksOf(hint).find(({ text }) => text === label);
      expect(pick).toBeDefined();
      await r.click(pick!.url);
      expect(r.sessionState.get(SID, "renderer")).toBe(renderer);
      const next = r.render(undefined, undefined, {
        by: "feed",
        fps: 30,
        surface: renderer === "web" ? "window" : undefined,
      });
      expect(textOf(next)).toContain("Debug ▾");
      expect(textOf(next)).toContain("Speed ·");
      if (renderer === "web")
        expect(textOf(next)).toContain("Shatter & Assemble");
      else {
        await r.click(link(next, "WebKit"));
        expect(r.sessionState.get(SID, "renderer")).toBe("web");
      }
    } finally {
      r.dispose();
    }
  },
);

test("Debug offers the same Juiced restart and withholds unavailable renderers", async () => {
  const r = settingsMenuRig(TWO_SEGMENT_ROOT);
  try {
    const native = await openDebug(r);
    expect(linksOf(native).map(({ text }) => text)).not.toContain("Tmux Pane");
    r.displays = {
      attached: false,
      relaunchPid: 314,
      directWindow: true,
      windowIssue: "needs Accessibility access",
    };
    const hint = r.render();
    expect(effectsOf(link(hint, "Juiced"))).toEqual([
      { verb: "attach-renderer", args: [SID, "314", expect.any(String)] },
    ]);
    expect(linksOf(hint).map(({ text }) => text)).not.toContain("WebKit");
    expect(linksOf(hint).map(({ text }) => text)).not.toContain("Tmux Pane");
    r.displays = { ...r.displays, windowIssue: "" };
    expect(effectsOf(link(r.render(), "WebKit"))).toEqual([
      { verb: "set-state", args: [SID, "renderer", "web"] },
    ]);
    r.tmuxPane = "%1";
    await r.click(link(r.render(), "Tmux Pane"));
    expect(r.sessionState.get(SID, "renderer")).toBe("tmux");
  } finally {
    r.dispose();
  }
});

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
    await click(ABOUT_BUTTON);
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
    await click(ABOUT_BUTTON);
    expect(textOf(draw())).toContain("padding");
    await showTab(r, "look");
    await click("switch");
    await click("Shatter → Scramble");
    expect(textOf(draw())).not.toContain(ABOUT_BUTTON);
    await click("🍫");
    await click(ABOUT_BUTTON);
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
    await click(ABOUT_BUTTON);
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
