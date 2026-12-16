import { cellLen, decodeAnsi } from "@promptctl/rich-js";
import { panelRows } from "../../src/bar-window/panel-rows";
import { choreograph, sample } from "../../src/render/choreography";
import { composeBar, textOf, type Frame } from "../../src/render/frame";
import { juicedPicture } from "../../src/render/juiced-glyphs";
import { partKey } from "../../src/render/part";
import { inPixels } from "../../src/render/picture";

const fitted = (rows: Frame<string>["rows"]): Frame<string> => ({
  depth: "truecolor",
  rows,
  nextChange: Infinity,
  motion: "still",
  pending: [],
});

const pixels = (scene: ReturnType<typeof juicedPicture<string>>) =>
  inPixels(scene.picture, ({ box }) => ({
    x: box.x * 9,
    y: box.y * 18,
    w: box.w * 9,
    h: box.h * 18,
  }));

test("the projected Juiced handoff keeps styled runs, dividers and terminal columns through the scramble", () => {
  const link = "https://example.org/cells";
  const label = { kind: "body", key: "badge-a" } as const;
  const join = { kind: "join", left: label.key, right: "badge-b" } as const;
  const final = fitted([
    {
      kind: "bar",
      runs: [
        { text: "é👩‍💻", fg: "color(2)", bg: "#291647", link, [partKey]: label },
        { text: "\ue0b0", fg: "#291647", bg: "#146156", [partKey]: join },
        {
          text: "é👩‍💻",
          bg: "#146156",
          [partKey]: { kind: "body", key: "badge-b" },
        },
      ],
    },
    {
      kind: "bar",
      runs: [
        { text: "a", fg: "#ee0000", [partKey]: label },
        { text: "\ufe0f\u20e3", fg: "#0000ee", [partKey]: label },
        { text: "界", attrs: ["bold"], [partKey]: label },
      ],
    },
  ]);
  const incoming = juicedPicture(final);
  const outgoing = juicedPicture(fitted([]));
  const plan = choreograph(pixels(outgoing), pixels(incoming), 8);
  const ready = Math.max(...plan.cues.map((cue) => cue.start));
  const moving = incoming.paint(sample(plan, ready).solids);
  expect(moving.rows[0]?.runs[0]).toMatchObject({
    fg: "color(2)",
    bg: "#291647",
    link,
  });
  expect(moving.rows[0]?.runs[1]).toEqual(final.rows[0]?.runs[1]);
  expect(textOf(moving)).not.toBe(textOf(final));
  expect(
    moving.rows.map((row) => row.runs.map((run) => cellLen(run.text))),
  ).toEqual(final.rows.map((row) => row.runs.map((run) => cellLen(run.text))));
  const panel = panelRows(moving);
  expect(panel[0]?.runs[0]).toMatchObject({ bg: "#291647", clickable: true });
  const ansi = composeBar(moving);
  expect(decodeAnsi(ansi).plain.split("\n").map(cellLen)).toEqual(
    decodeAnsi(composeBar(final)).plain.split("\n").map(cellLen),
  );
  expect(panel.map((row) => row.runs.map((run) => run.text))).toEqual(
    moving.rows.map((row) => row.runs.map((run) => run.text)),
  );
  const settled = incoming.paint(sample(plan, plan.duration).solids);
  expect(composeBar(settled)).toBe(composeBar(final));
  expect(panelRows(settled)).toEqual(panelRows(final));
});

test("backspace shades its cleared tail and a changing endcap can leave beside a held label", () => {
  const label = { kind: "body", key: "letter" } as const;
  const endcap = { kind: "join", left: label.key } as const;
  const before = juicedPicture(
    fitted([
      {
        kind: "bar",
        runs: [
          { text: "one 👩‍💻two", bg: "#235412", [partKey]: label },
          { text: "\ue0b0", fg: "#235412", [partKey]: endcap },
        ],
      },
    ]),
  );
  const empty = juicedPicture(fitted([]));
  const departure = choreograph(before.picture, empty.picture, 42);
  const [cue] = departure.cues;
  const backspacing = before.paint(
    sample(departure, cue!.start + 0.65 * (cue!.end - cue!.start)).solids,
  );
  expect(textOf(backspacing)).toMatch(/^one.*█▓/u);
  expect(backspacing.rows[0]?.runs.at(-1)).toMatchObject({
    text: "\ue0b0",
    fg: "#235412",
  });
  expect(cellLen(textOf(backspacing))).toBe(10);
  expect(textOf(before.paint(sample(departure, cue!.end).solids))).toMatch(
    /^ +$/,
  );

  const after = juicedPicture(
    fitted([
      {
        kind: "bar",
        runs: [{ text: "one 👩‍💻two", bg: "#235412", [partKey]: label }],
      },
    ]),
  );
  const endcapOnly = choreograph(before.picture, after.picture, 42, new Set());
  const [endcapExit] = endcapOnly.cues;
  const shared = sample(endcapOnly, endcapExit!.impact);
  expect(shared.solids.map((solid) => solid.section.key)).toEqual([
    label.key,
    label.key,
  ]);
  expect(textOf(after.paint(shared.solids))).toBe("one 👩‍💻two");
  expect(textOf(before.paint(shared.solids)).at(-1)).toBe("\ue0b0");
});

test("a single wide glyph gives its columns to the cursor before clearing", () => {
  const wide = juicedPicture(fitted([{ kind: "bar", runs: [{ text: "👩‍💻" }] }]));
  const empty = juicedPicture(fitted([]));
  const plan = choreograph(wide.picture, empty.picture, 13);
  const [exit] = plan.cues;
  expect(textOf(wide.paint(sample(plan, exit!.end - 1).solids))).toBe("█▓");
  expect(textOf(wide.paint(sample(plan, exit!.end).solids))).toBe("  ");
});
