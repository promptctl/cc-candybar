import { DOOR_GLYPH } from "../../src/config/glyph-library";

// A segment with a setting and an author's menu, placed by its name.
export const RESTART_CONFIG = `{
  actions: { applyStyle: { set: "style", from: "styles" } },
  segments: {
    clock: {
      description: "a clock",
      template: 'c{{ .settings.n }} {{ menu "applyStyle" "▸" "▾" }}',
      settings: { n: { label: 'n', domain: { min: 1, max: 3 }, default: 1 } },
    },
    plain: { template: 'plain' },
  },
  root: { h: ['plain', 'clock'] },
}
`;

export const CONFIRMATION = {
  before: [["▸"], [DOOR_GLYPH], ["⚙ config"], ["▶"], ["⟲"]],
  after: [["↶"], ["◁"]],
} as const;

export const UNSAVED_EDIT = {
  before: [["▸"], [DOOR_GLYPH], ["✎ arrange"], ["☐ Live View"], ["✖", 2]],
  after: [["↶"], ["✓ done"]],
} as const;
