import {
  isUnderlined,
  pictureOfCells,
  type PanelRun,
} from "../../src/render/picture";

// A concealed cell shows nothing. The panel's decoration and the motion
// picture's ink read one rule, so neither draws an underline with its own
// colour under concealed text.
describe("a concealed underlined run", () => {
  const run = {
    text: "x",
    attrs: ["conceal"],
    underline: "single",
    underlineColor: "#ff0000",
  } as unknown as PanelRun;
  const cell = { row: 0, offset: 0, from: 0, to: 1, text: "x", run };

  it("is not underlined", () => {
    expect(isUnderlined(run)).toBe(false);
  });

  it("has no ink in the picture, even on a blank cell", () => {
    const blank = { ...cell, text: " " };
    expect(pictureOfCells([[blank]]).lines[0]![0]!.ink).toBeUndefined();
  });

  it("is underlined when shown", () => {
    const shown = { ...run, attrs: [] } as unknown as PanelRun;
    expect(isUnderlined(shown)).toBe(true);
    expect(pictureOfCells([[{ ...cell, text: " ", run: shown }]]).lines[0]![0]!.ink).toBe("#ff0000");
  });
});
