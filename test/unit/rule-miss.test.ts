// [LAW:behavior-not-structure] The name a style or effect rule produced is
// decided in its slot's domain: a member decides and warns of nothing, and
// anything else is the slot's floor with one warning naming where the rule was
// written, the name it produced and the floor the bar wears instead.

import { IDENTITY } from "@promptctl/rich-js";

import {
  decideRuleName,
  EFFECT_DOMAIN,
  EFFECT_FLOOR,
  STYLE_FLOOR,
  styleDomain,
} from "../../src/themes/policy";

const VAPOR = { ...IDENTITY, hueShift: 90 };
const DECLARED = styleDomain({ none: IDENTITY, vapor: VAPOR });

describe("the name a style rule produced", () => {
  test("a declared style decides and warns of nothing", () => {
    expect(decideRuleName(DECLARED, "vapor", "globals.style")).toEqual({
      decided: { kind: "decided", name: "vapor", value: VAPOR },
      warning: null,
    });
  });

  test("a name no style declares is the floor, warned of with the rule's path and the name", () => {
    expect(decideRuleName(DECLARED, "vapour", "globals.style")).toEqual({
      decided: { kind: "decided", name: STYLE_FLOOR, value: IDENTITY },
      warning:
        'globals.style rendered "none": "vapour" names no declared style',
    });
  });

  test("a rule that produced nothing is told so too", () => {
    expect(decideRuleName(DECLARED, "", "globals.style").warning).toBe(
      'globals.style rendered "none": "" names no declared style',
    );
  });

  test("the floor is the config's own none", () => {
    expect(
      decideRuleName(styleDomain({ none: VAPOR }), "missing", "globals.style")
        .decided,
    ).toEqual({ kind: "decided", name: STYLE_FLOOR, value: VAPOR });
  });

  test("none is a member of a config that declares no style at all", () => {
    expect(
      decideRuleName(styleDomain({}), STYLE_FLOOR, "globals.style"),
    ).toEqual({
      decided: { kind: "decided", name: STYLE_FLOOR, value: IDENTITY },
      warning: null,
    });
  });
});

describe("the name an effect rule produced", () => {
  test("a catalogue effect decides and warns of nothing", () => {
    expect(decideRuleName(EFFECT_DOMAIN, "pulse", "globals.effect")).toEqual({
      decided: { kind: "decided", name: "pulse", value: "pulse" },
      warning: null,
    });
  });

  test("none is a member: a rule choosing a still bar warns of nothing", () => {
    expect(
      decideRuleName(EFFECT_DOMAIN, EFFECT_FLOOR, "globals.effect").warning,
    ).toBeNull();
  });

  test("a name no effect has is the floor, warned of with the rule's path and the name", () => {
    expect(
      decideRuleName(EFFECT_DOMAIN, "shimer", "presets.focus.globals.effect"),
    ).toEqual({
      decided: { kind: "decided", name: EFFECT_FLOOR, value: EFFECT_FLOOR },
      warning:
        'presets.focus.globals.effect rendered "none": "shimer" names no effect',
    });
  });
});
