// [LAW:one-source-of-truth] The loaded config is shown back in the spelling a
// file writes it: each stamped domain kind returns to its authored shape.
// Pinned per kind because the conversion dispatches on the kind and a kind
// without its own spelling must not take another's.

import { authoredConfig } from "../../src/config/dsl-types";
import type { DslConfig, SettingDecl } from "../../src/config/dsl-types";
import { DEFAULT_DSL_CONFIG } from "../../src/config/default-dsl-config";

const withSettings = (settings: Record<string, SettingDecl>): DslConfig => {
  const [, seg] = Object.entries(DEFAULT_DSL_CONFIG.segments)[0]!;
  return {
    ...DEFAULT_DSL_CONFIG,
    segments: { probe: { ...seg, settings } },
  };
};

describe("authoredConfig spells each setting domain kind as a file writes it", () => {
  it.each<[string, SettingDecl, unknown]>([
    ["bool", { label: "b", domain: { kind: "bool" }, default: true }, "bool"],
    [
      "theme",
      { label: "t", domain: { kind: "theme" }, default: "follow" },
      "theme",
    ],
    [
      "implied",
      {
        label: "i",
        domain: { kind: "implied", name: "effects" },
        default: "none",
      },
      "effects",
    ],
    [
      "words",
      {
        label: "w",
        domain: { kind: "words", words: ["a", "b"] },
        default: "a",
      },
      ["a", "b"],
    ],
    [
      "range",
      {
        label: "r",
        domain: { kind: "range", min: 0, max: 9, step: 1, atLeast: "other" },
        default: 3,
      },
      { min: 0, max: 9, step: 1, atLeast: "other" },
    ],
  ])("%s", (_kind, decl, authored) => {
    const out = authoredConfig(withSettings({ probe: decl })).segments.probe!
      .settings!.probe!;
    expect(out).toEqual({
      label: decl.label,
      default: decl.default,
      domain: authored,
    });
  });
});
