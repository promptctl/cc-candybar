import { isUnderlined, pictureOf, type PanelRun } from "../../src/render/picture";

// A coloured underline can remain visible even when its glyph is a space.
test.each([true, false])("a blank cell's underline follows conceal=%s", (conceal) => {
  const run: PanelRun = {
    text: " ",
    attrs: conceal ? ["conceal"] : [],
    clickable: false,
    underline: "single",
    underlineColor: "#ff0000",
  };
  const picture = pictureOf([{ runs: [run] }]);
  expect(isUnderlined(run)).toBe(!conceal);
  expect(picture.lines[0]![0]!.ink).toBe(conceal ? undefined : "#ff0000");
});
