import { textOf } from "../../src/render/frame";
import type { Frame } from "../../src/render/frame";
import { linksOf } from "../../src/click/read";
import { DEFAULT_DSL_CONFIG } from "../../src/config/default-dsl-config";
import {
  ADD_GLYPH,
  DISCLOSURE_GLYPH_CLOSED,
  DISCLOSURE_GLYPH_OPEN,
} from "../../src/config/glyph-library";
import { EDIT_NS } from "../../src/config/reserved-names";
import { effectsOf, menuTriggerOf } from "../helpers/click";
import { buildRig } from "../helpers/rig";
import { sessionIdOf } from "../../src/daemon/foundations/session-id";
import { arrange } from "../helpers/configure";

const SID = sessionIdOf("s1");

test("opening an insertion menu distinguishes its trigger from the other gaps", async () => {
  const rig = buildRig({
    source: "{ root: { h: ['directory', 'model'] } }",
    base: DEFAULT_DSL_CONFIG,
    sessionId: SID,
  });
  try {
    arrange(rig.ctx, SID);
    const draw = () => rig.draw().frame;
    const row = (frame: Frame) =>
      textOf(frame)
        .split("\n")
        .find((line) => line.includes(ADD_GLYPH));
    const closed = draw();
    const openers = linksOf(closed).filter(({ url }) =>
      menuTriggerOf(rig.config, effectsOf(url))?.member.startsWith(EDIT_NS),
    );
    expect(openers.length).toBeGreaterThan(1);
    expect(row(closed)).not.toContain(ADD_GLYPH + DISCLOSURE_GLYPH_CLOSED);
    await rig.click(openers[0]!.url);
    const opened = row(draw());
    expect(opened).toBeDefined();
    expect(opened).not.toBe(row(closed));
    expect(opened).not.toContain(ADD_GLYPH + DISCLOSURE_GLYPH_OPEN);
  } finally {
    rig.dispose();
  }
});
