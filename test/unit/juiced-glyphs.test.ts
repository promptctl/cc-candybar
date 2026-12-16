import { cellLen, decodeAnsi } from "@promptctl/rich-js";
import { panelRows } from "../../src/bar-window/panel-rows";
import { choreograph, sample } from "../../src/render/choreography";
import { composeBar, textOf } from "../../src/render/frame";
import { juicedPicture } from "../../src/render/juiced-glyphs";
import { partKey } from "../../src/render/part";
import { inPixels } from "../../src/render/picture";
import { drawStartup, type Startup } from "../../src/renderer/juiced-startup";
import { instantOf, tickFromMilliseconds } from "../../src/utils/instant";
import { barOf } from "../helpers/drawn-frame";

const pixels = (scene: ReturnType<typeof juicedPicture>) =>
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
  const final = barOf(
    [
      { text: "é👩‍💻", fg: "color(2)", bg: "#291647", link, [partKey]: label },
      { text: "\ue0b0", fg: "#291647", bg: "#146156", [partKey]: join },
      {
        text: "é👩‍💻",
        bg: "#146156",
        [partKey]: { kind: "body", key: "badge-b" },
      },
    ],
    [
      { text: "a", fg: "#ee0000", [partKey]: label },
      { text: "\ufe0f\u20e3", fg: "#0000ee", [partKey]: label },
      { text: "界", attrs: ["bold"], [partKey]: label },
    ],
  );
  const incoming = juicedPicture(final);
  const outgoing = juicedPicture(barOf());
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
    barOf([
      { text: "one 👩‍💻two", bg: "#235412", [partKey]: label },
      { text: "\ue0b0", fg: "#235412", [partKey]: endcap },
    ]),
  );
  const empty = juicedPicture(barOf());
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
    barOf([{ text: "one 👩‍💻two", bg: "#235412", [partKey]: label }]),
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
  const wide = juicedPicture(barOf([{ text: "👩‍💻" }]));
  const empty = juicedPicture(barOf());
  const plan = choreograph(wide.picture, empty.picture, 13);
  const [exit] = plan.cues;
  expect(textOf(wide.paint(sample(plan, exit!.end - 1).solids))).toBe("█▓");
  expect(textOf(wide.paint(sample(plan, exit!.end).solids))).toBe("  ");
});

test("the backspace cursor crosses spaces erased between letters", () => {
  const before = juicedPicture(barOf([{ text: "A  B" }]));
  const empty = juicedPicture(barOf());
  const [cue] = choreograph(before.picture, empty.picture, 13).cues;
  const frame = before.paint([
    { phase: "moving", section: cue!.section, cue: cue!, progress: 0.5 },
  ]);
  expect(textOf(frame)).toBe("A █▓");
});

const ready = { kind: "ready", seed: 13 } satisfies Startup;
const at = (ms: number) => ({
  at: instantOf(new Date(ms)),
  tick: tickFromMilliseconds(ms),
});
const bar = (...labels: string[]) =>
  barOf(
    labels.map((text, i) => ({
      text,
      [partKey]: { kind: "body", key: String(i) },
    })),
  );

test("startup waits for a pending fit and late labels use its existing deadline", () => {
  const pending = { ...bar(), pending: ["reading"] };
  expect(drawStartup(ready, pending, "juiced", at(0))).toEqual({
    frame: pending,
  });
  const first = drawStartup(ready, bar("A fitted label"), "juiced", at(900));
  expect(first.change?.event).toBe("started");
  expect(textOf(first.frame)).not.toBe("A fitted label");
  const updated = bar("A fitted label", "A later label");
  const playing = drawStartup(first.change!.next, updated, "juiced", at(1020));
  expect(playing.frame.motion).toBe("moves");
  expect(textOf(playing.frame)).not.toContain("A later label");
  const settled = drawStartup(first.change!.next, updated, "juiced", at(1450));
  expect(settled.change?.event).toBe("settled");
  expect(settled.frame).toBe(updated);
  expect(settled.frame.nextChange).toBe(Infinity);
});

test("an empty fit settles directly once its sources have answered", () => {
  const empty = bar();
  const observed = drawStartup(ready, empty, "juiced", at(0));
  expect(observed.change?.event).toBe("empty");
  const later = bar("Shown after startup");
  expect(
    drawStartup(observed.change!.next, later, "juiced", at(100)).frame,
  ).toBe(later);
});

test("a fitted blank, divider and blank action stay in place during startup", () => {
  const blank = {
    text: "  ",
    bg: "#242348",
    [partKey]: { kind: "body", key: "blank" } as const,
  };
  const divider = {
    text: "\ue0b0",
    fg: "#242348",
    [partKey]: { kind: "join", left: "blank" } as const,
  };
  const action = {
    text: "  ",
    link: "https://example.org/blank-action",
    [partKey]: { kind: "body", key: "blank-action" } as const,
  };
  const row = bar("One label").rows[0]!;
  const body = barOf([...row.runs, blank, divider, action]);
  const first = drawStartup(ready, body, "juiced", at(0));
  expect(first.frame.rows[0]?.runs.slice(-3)).toEqual([blank, divider, action]);
  const settled = drawStartup(first.change!.next, body, "juiced", at(550));
  expect(settled.change?.event).toBe("settled");
  expect(settled.frame).toBe(body);
});

test("covering an active startup ends it without replay on uncover", () => {
  const body = bar("First", "Second");
  const waiting = drawStartup(ready, body, "covered", at(0));
  expect(waiting).toEqual({ frame: body });
  const first = drawStartup(ready, body, "juiced", at(120));
  expect(first.change?.event).toBe("started");
  const covered = drawStartup(first.change!.next, bar(), "covered", at(200));
  expect(covered.change?.event).toBe("interrupted");
  expect(drawStartup(covered.change!.next, body, "juiced", at(300)).frame).toBe(
    body,
  );
});

test("a first disabled presentation spends this session's startup", () => {
  const body = bar("Stays steady");
  const observed = drawStartup(ready, body, "disabled", at(0));
  expect(observed.change?.event).toBe("disabled");
  expect(drawStartup(observed.change!.next, body, "juiced", at(50)).frame).toBe(
    body,
  );
});
