import { linksOf } from "../../src/click/read";
import { textOf, type Frame } from "../../src/render/frame";
import { bodyOf } from "../../src/render/part";
import { debugSampleLabel } from "../../src/config/debug-segments";
import { durableConfig } from "../helpers/durable-config";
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
    },
    root: { h: ['directory', 'model', 'flagButton', 'extra'] },
  }`);
  const click = (label: string) => r.click(link(r.render(), label));
  const samples = () =>
    new Set(
      r
        .render()
        .rows.filter((row) => row.kind === "bar")
        .flatMap((row) => row.runs.map(bodyOf))
        .filter((key) => key?.includes("debugSample")),
    ).size;
  try {
    for (const label of ["🍫", "􀅴", "Debug", "x4"]) await click(label);
    expect(samples()).toBe(9);
    await click("Toggle extra");
    expect(samples()).toBe(12);
    await click("+16");
    expect(samples()).toBe(76);
    await click("Toggle extra");
    expect(samples()).toBe(73);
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
        const runs = rows.flatMap((row) => row.runs);
        const samples = runs.filter((run) =>
          bodyOf(run)?.includes("debugSample"),
        );
        expect(new Set(samples.map(bodyOf)).size).toBe(count);
        expect(samples.some((run) => run.link)).toBe(false);
        if (count > 0 && width === 180) {
          expect(
            rows[0]!.runs.some((run) => bodyOf(run)?.includes("debugSample")),
          ).toBe(true);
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
    expect(JSON.stringify(r.sessionState.drain())).not.toContain("preview");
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
    expect(JSON.stringify(r.sessionState.drain())).not.toContain("preview");
  } finally {
    r.dispose();
    durable.dispose();
  }
});
