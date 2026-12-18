import {
  PANEL_DUTY,
  THAWED,
  panelPhase,
} from "../../src/window-app/panel-phase";

const frozen = { kind: "frozen", departure: undefined } as const;

test("a panel native has ordered out draws nothing new but stays fitted", () => {
  expect(panelPhase("hidden", THAWED, 2)).toBe("idle");
  expect(panelPhase("unavailable", THAWED, 2)).toBe("idle");
  expect(PANEL_DUTY.idle).toEqual({
    display: "page",
    samples: false,
    clock: false,
  });
});

test("a panel whose pixels can appear without notice keeps its view current", () => {
  // Covered: native is about to order it in, or it is ordered in behind a
  // window that is no cover, such as a sibling session's panel.
  expect(panelPhase("covered", THAWED, 2)).toBe("current");
  expect(PANEL_DUTY.current).toEqual({
    display: "page",
    samples: true,
    clock: false,
  });
});

test("a panel on screen runs its clock", () => {
  expect(panelPhase("ready", THAWED, 2)).toBe("live");
  expect(PANEL_DUTY.live).toEqual({
    display: "page",
    samples: true,
    clock: true,
  });
});

test("an empty panel keeps sampling until the rows that let native place it", () => {
  expect(panelPhase("hidden", THAWED, 0)).toBe("current");
  expect(panelPhase("unavailable", THAWED, 0)).toBe("current");
  expect(panelPhase("ready", THAWED, 0)).toBe("live");
});

test("a frozen panel gives its display to the handoff whatever native says", () => {
  for (const presence of ["ready", "covered", "hidden", "unavailable"] as const)
    for (const rows of [0, 2])
      expect(panelPhase(presence, frozen, rows)).toBe("frozen");
  expect(PANEL_DUTY.frozen).toEqual({
    display: "handoff",
    samples: false,
    clock: false,
  });
});
