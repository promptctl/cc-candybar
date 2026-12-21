import { textOf } from "../../src/render/frame";
import { sessionIdOf } from "../../src/daemon/foundations/session-id";
import { POWERLINE } from "../helpers/powerline";
import { buildRig } from "../helpers/rig";

const SID = sessionIdOf("s1");
const SOURCE = `{
  segments: {
    a: { template: 'A', bg: 'surface' },
    b: { template: 'B', bg: 'surface' },
    c: { template: 'C', bg: 'accent' },
  },
  root: { v: [
    { h: ['a', 'b'] },
    { kind: 'group', name: 'outer', label: 'outer', key: 'acc',
      children: [{ h: ['c', { seg: 'a', id: 'a2' }, { seg: 'b', id: 'b2' }] }] },
  ] },
}`;

test.each([
  ["textual-dark", "truecolor"],
  ["catppuccin-latte", "ansi"],
] as const)(
  "adjacent cells use filled joins in %s at %s",
  (palette, colorCompatibility) => {
    const authored = buildRig({
      source: SOURCE.replace("{", `{ globals: { palette: '${palette}' },`),
      sessionId: SID,
    });
    try {
      authored.sessionState.set(SID, "acc", "outer");
      const rows = textOf(
        authored.draw({ opts: { colorCompatibility } }).frame,
      ).split("\n");
      const body = rows.find((row) => row.includes("C"));
      expect(body).toBeDefined();
      expect(body).toContain(POWERLINE.glyph);
      const bar = rows.find((row) => row.includes("A") && row.includes("B"));
      expect(bar).toBeDefined();
      expect(bar).toContain(POWERLINE.glyph);
      expect(rows.join("\n")).toContain(POWERLINE.glyph);
      expect(rows.join("\n")).not.toContain("\u{E0B1}");
    } finally {
      authored.dispose();
    }
  },
);
