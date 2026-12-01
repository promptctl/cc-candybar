// [LAW:behavior-not-structure] The name a style or effect rule produced is
// decided in its slot's domain: a member decides and reports nothing, and
// anything else is the slot's floor with one report naming where the rule was
// written, the name it produced and the floor the bar wears instead.

import { IDENTITY } from "@promptctl/rich-js";

import {
  decideEffectName,
  decideStyleName,
  EFFECT_FLOOR,
  STYLE_FLOOR,
} from "../../src/themes/policy";

const VAPOR = { ...IDENTITY, hueShift: 90 };
const DECLARED = { none: IDENTITY, vapor: VAPOR };

// A decision and what it reported.
function deciding<Decided>(
  decide: (report: (message: string) => void) => Decided,
): { decided: Decided; said: string[] } {
  const said: string[] = [];
  return { decided: decide((message) => said.push(message)), said };
}

describe("decideStyleName", () => {
  test("a declared style decides and reports nothing", () => {
    expect(
      deciding((report) =>
        decideStyleName("vapor", DECLARED, "globals.style", report),
      ),
    ).toEqual({
      decided: { kind: "decided", name: "vapor", value: VAPOR },
      said: [],
    });
  });

  test("a name no style declares is the floor, reported with the rule's path and the name", () => {
    expect(
      deciding((report) =>
        decideStyleName("vapour", DECLARED, "globals.style", report),
      ),
    ).toEqual({
      decided: { kind: "decided", name: STYLE_FLOOR, value: IDENTITY },
      said: ['globals.style rendered "none": "vapour" names no declared style'],
    });
  });

  test("a rule that produced nothing is told so too", () => {
    expect(
      deciding((report) => decideStyleName("", DECLARED, "globals.style", report))
        .said,
    ).toEqual(['globals.style rendered "none": "" names no declared style']);
  });

  test("the floor is the config's own none", () => {
    const own = { none: VAPOR };
    expect(
      deciding((report) =>
        decideStyleName("missing", own, "globals.style", report),
      ).decided,
    ).toEqual({ kind: "decided", name: STYLE_FLOOR, value: VAPOR });
  });

  test("none is a member of a config that declares no style at all", () => {
    expect(
      deciding((report) =>
        decideStyleName(STYLE_FLOOR, {}, "globals.style", report),
      ),
    ).toEqual({
      decided: { kind: "decided", name: STYLE_FLOOR, value: IDENTITY },
      said: [],
    });
  });
});

describe("decideEffectName", () => {
  test("a catalogue effect decides and reports nothing", () => {
    expect(
      deciding((report) => decideEffectName("pulse", "globals.effect", report)),
    ).toEqual({
      decided: { kind: "decided", name: "pulse", value: "pulse" },
      said: [],
    });
  });

  test("none is a member: a rule choosing a still bar reports nothing", () => {
    expect(
      deciding((report) =>
        decideEffectName(EFFECT_FLOOR, "globals.effect", report),
      ).said,
    ).toEqual([]);
  });

  test("a name no effect has is the floor, reported with the rule's path and the name", () => {
    expect(
      deciding((report) =>
        decideEffectName(
          "shimer",
          "presets.focus.globals.effect",
          report,
        ),
      ),
    ).toEqual({
      decided: { kind: "decided", name: EFFECT_FLOOR, value: EFFECT_FLOOR },
      said: [
        'presets.focus.globals.effect rendered "none": "shimer" names no effect',
      ],
    });
  });
});
