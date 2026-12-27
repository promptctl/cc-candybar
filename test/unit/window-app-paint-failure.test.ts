import { describeFailure, motionFailure } from "../../src/render/paint-failure";

test("the renderer reports the graphics error and the guide identifies the missing cell", () => {
  expect(motionFailure(Error("lost context")).line).toContain("lost context");
  expect(describeFailure({ why: "short-row", row: 1, column: 0 })).toBe(
    "Row 2: missing text at column 1",
  );
});
