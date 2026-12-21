import { paintWarnings } from "../../src/window-app/paint-failure";

test("the panel reports the first affected row once per cause", () => {
  const warnings: string[] = [];
  const report = paintWarnings((message) => warnings.push(message));

  report({ why: "run-count", row: 1, expected: 8, found: 7 });
  report({ why: "run-count", row: 3, expected: 5, found: 2 });
  report({ why: "short-row", row: 1, column: 0 });
  report({ why: "glyph-text", row: 0, slot: 3 });

  expect(warnings).toEqual([
    "Canvas paint failed. Row 2: expected 8 runs, found 7",
    "Canvas paint failed. Row 2: missing text at column 1",
    "Canvas paint failed. Row 1: glyph mismatch in slot 4",
  ]);
});
