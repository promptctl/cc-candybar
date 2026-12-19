import { panelPhase } from "../../src/window-app/panel-phase";

const thawed = undefined;

test.each(["hidden", "unavailable"] as const)(
  "a %s panel samples until it has rows to place, then idles",
  (presence) => {
    expect(panelPhase(presence, thawed, 0)).toMatchObject({
      samples: true,
      clock: false,
    });
    expect(panelPhase(presence, thawed, 2)).toEqual({
      kind: "idle",
      samples: false,
      clock: false,
    });
  },
);

test.each([0, 2])(
  "a covered panel with %i rows stays current without a clock",
  (rows) => {
    expect(panelPhase("covered", thawed, rows)).toEqual({
      kind: "current",
      samples: true,
      clock: false,
    });
  },
);

test.each([0, 2])("a visible panel with %i rows runs its clock", (rows) => {
  expect(panelPhase("ready", thawed, rows)).toEqual({
    kind: "live",
    samples: true,
    clock: true,
  });
});

test("a frozen panel gives its display to the handoff whatever native says", () => {
  for (const presence of ["ready", "covered", "hidden", "unavailable"] as const)
    for (const rows of [0, 2])
      expect(panelPhase(presence, { departure: undefined }, rows)).toEqual({
        kind: "frozen",
        samples: false,
        clock: false,
      });
});
