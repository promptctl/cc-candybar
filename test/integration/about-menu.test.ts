import { ABOUT_GLYPH } from "../../src/config/about-glyphs";
import { linksOf } from "../../src/click/read";
import { textOf, type Frame } from "../../src/render/frame";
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
  "the About button swaps the open menu for About and restores the previous tab at %i columns",
  async (width) => {
    const r = settingsMenuRig(TWO_SEGMENT_ROOT, undefined, width);
    const click = (label: string) => r.click(link(r.render(), label));
    try {
      expect(textOf(r.render())).not.toContain(ABOUT_GLYPH);
      await click("🍫");
      expect(textOf(r.render())).toContain(`✖ ${ABOUT_GLYPH}`);
      await showTab(r, "config");
      expect(textOf(r.render())).toContain("padding");
      await click(ABOUT_GLYPH);
      const about = textOf(r.render());
      expect(about).toContain("About · Candybar");
      expect(about).toContain("native statusline");
      expect(about).not.toMatch(/padding|arrange|session/);
      await click("Debug");
      expect(textOf(r.render())).toContain("Animations need");
      await click(ABOUT_GLYPH);
      expect(textOf(r.render())).toContain("padding");
      await click(ABOUT_GLYPH);
      expect(textOf(r.render())).not.toContain("Animations need");
      await click("✖");
      expect(textOf(r.render())).not.toContain(ABOUT_GLYPH);
      await click("🍫");
      expect(textOf(r.render())).toContain("arrange");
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
    await click(ABOUT_GLYPH);
    await click("Debug");
    expect(textOf(draw())).toContain("Shatter & Assemble");
    expect(textOf(draw())).not.toContain("Replay last");
    await click("¼×");
    expect(textOf(draw())).toContain("[¼×]");
    await click("Flash");
    expect(textOf(draw())).toContain("Debug ▾");
    await click(ABOUT_GLYPH);
    expect(textOf(draw())).toContain("padding");
    await showTab(r, "look");
    await click("switch");
    await click("Shatter → Scramble");
    expect(textOf(draw())).not.toContain(ABOUT_GLYPH);
    await click("🍫");
    await click(ABOUT_GLYPH);
    await click("Debug");
    expect(textOf(draw())).toContain("[¼×]");
    await click("½×");
    await click("Replay last");
    expect(textOf(draw())).toContain("[½×]");
    await click("Recoil");
    await click("Debug");
    expect(textOf(draw())).toContain("Debug ▸");
    expect(textOf(draw())).not.toContain("Recoil");
    await click(ABOUT_GLYPH);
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
