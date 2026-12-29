import { asStatusText } from "../../vendor/cc-extra/src/statusline-push.js";
import { hitAt, touchOf } from "../../src/bar-pane/hit-test";
import { paint } from "../../src/bar-pane/paint";
import { VERB_COPY } from "../../src/click/wire";
import { publishingFrames } from "../../src/daemon/foundations/frame-publication";
import { actionTarget } from "../../src/render/drawn-link";
import { hitMapOf } from "../../src/render/hit-map";
import { TEST_SIGNER } from "../helpers/link-signer";
import { backspace, cellLen, decodeAnsi } from "@promptctl/rich-js";
import { panelRows } from "../../src/bar-window/panel-rows";
import { choreograph, sample } from "../../src/render/choreography";
import { composeBar, textOf } from "../../src/render/frame";
import {
  glyphEffect,
  paintGlyphs,
  type GlyphAnimation,
} from "../../src/render/glyph-motion";
import { entrances } from "../../src/render/animations";
import { glyphPicture } from "../../src/render/glyph-frame";
import { partKey } from "../../src/render/part";
import { inPixels } from "../../src/render/picture";
import {
  drawStartup,
  selectStartup,
  startupViewOf,
  type Startup,
} from "../../src/renderer/terminal-startup";
import { instantOf, tickFromMilliseconds } from "../../src/utils/instant";
import { barOf } from "../helpers/drawn-frame";

const scrambleIn = entrances.scramble.motion;
const typeIn = entrances.typeIn.motion;

const cellPicture = (frame: ReturnType<typeof barOf>) =>
  glyphPicture(frame, scrambleIn.glyphs);
const pixels = (scene: ReturnType<typeof glyphPicture>) =>
  inPixels(scene.picture, ({ box }) => ({
    x: box.x * 9,
    y: box.y * 18,
    w: box.w * 9,
    h: box.h * 18,
  }));

test("the projected ANSI handoff keeps styled runs, dividers and terminal columns through the scramble", () => {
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
  const incoming = cellPicture(final);
  const outgoing = cellPicture(barOf());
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
  const before = cellPicture(
    barOf([
      { text: "one 👩‍💻two", bg: "#235412", [partKey]: label },
      { text: "\ue0b0", fg: "#235412", [partKey]: endcap },
    ]),
  );
  const empty = cellPicture(barOf());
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

  const after = cellPicture(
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
  const wide = cellPicture(barOf([{ text: "👩‍💻" }]));
  const empty = cellPicture(barOf());
  const plan = choreograph(wide.picture, empty.picture, 13);
  const [exit] = plan.cues;
  expect(textOf(wide.paint(sample(plan, exit!.end - 1).solids))).toBe("█▓");
  expect(textOf(wide.paint(sample(plan, exit!.end).solids))).toBe("  ");
});

test("the backspace cursor crosses spaces erased between letters", () => {
  const before = cellPicture(barOf([{ text: "A  B" }]));
  const empty = cellPicture(barOf());
  const [cue] = choreograph(before.picture, empty.picture, 13).cues;
  const frame = before.paint([
    { phase: "moving", section: cue!.section, cue: cue!, progress: 0.5 },
  ]);
  expect(textOf(frame)).toBe("A █▓");
});

test("backspace removes paper even at an originally blank column", () => {
  const before = cellPicture(barOf([{ text: "CANDY BAR", bg: "#235412" }]));
  const empty = cellPicture(barOf());
  const cue = choreograph(before.picture, empty.picture, 13).cues[0]!;
  const space = cue.section.glyphs.find((g) => g.text === " ")!;
  const read = (progress: number) =>
    paintGlyphs(scrambleIn.glyphs, [
      { phase: "moving", section: cue.section, cue, progress },
    ]).get(space.id);
  expect(read(0)).toBe(" ");
  expect(read(0.99)).toBeNull();
  const clear = before.paint([
    { phase: "moving", section: cue.section, cue, progress: 0.99 },
  ]);
  expect(clear.rows[0]!.runs).toEqual([
    { text: "█▓▒░", bg: "#235412" },
    { text: "     " },
  ]);
});

const ready = {
  kind: "ready",
  seed: 13,
  lane: "statusline",
} satisfies Startup;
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

test("Auto scrambles in reading order and the saved typeIn choice still types the last label first", () => {
  const body = bar("First label", "Last label");
  function sample(startupAnimation: "auto" | "scramble" | "typeIn") {
    const view = startupViewOf(
      "ansi",
      { transitions: true, startupAnimation },
      false,
    );
    const first = drawStartup(ready, body, view, at(0));
    const middle = drawStartup(first.change!.next, body, view, at(650));
    return [textOf(first.frame), textOf(middle.frame)];
  }
  const automatic = sample("auto");
  expect(automatic).toEqual(sample("scramble"));
  expect(automatic[1]).toMatch(/^First label/);
  expect(automatic[1]).not.toContain("Last label");
  const reverse = sample("typeIn");
  expect(reverse[1]).toMatch(/█.*Last label$/);
});

test("an entrance in flight keeps its cursor and the next one takes the new paint", () => {
  const body = bar("An incoming label with room for the cursor");
  const first = drawStartup(ready, body, typeIn, at(0));
  const playing = drawStartup(first.change!.next, body, scrambleIn, at(200));
  expect(textOf(playing.frame)).toContain("█▓▒░");
  const next = drawStartup(ready, body, scrambleIn, at(300));
  expect(textOf(next.frame)).not.toContain("█▓▒░");
  expect(next.frame.motion).toBe("moves");
});

test("startup waits for a pending fit and late labels use its existing deadline", () => {
  const pending = { ...bar(), pending: ["reading"] };
  expect(drawStartup(ready, pending, scrambleIn, at(0))).toEqual({
    frame: pending,
  });
  const first = drawStartup(ready, bar("A fitted label"), scrambleIn, at(900));
  expect(first.change?.event).toBe("started");
  expect(textOf(first.frame)).not.toBe("A fitted label");
  const updated = bar("A fitted label", "A later label");
  const playing = drawStartup(
    first.change!.next,
    updated,
    scrambleIn,
    at(1020),
  );
  expect(playing.frame.motion).toBe("moves");
  expect(textOf(playing.frame)).not.toContain("A later label");
  const settled = drawStartup(
    first.change!.next,
    updated,
    scrambleIn,
    at(1450),
  );
  expect(settled.change?.event).toBe("settled");
  expect(settled.frame).toBe(updated);
  expect(settled.frame.nextChange).toBe(Infinity);
});

test("an empty fit settles directly once its sources have answered", () => {
  const empty = bar();
  const observed = drawStartup(ready, empty, scrambleIn, at(0));
  expect(observed.change?.event).toBe("empty");
  const later = bar("Shown after startup");
  expect(
    drawStartup(observed.change!.next, later, scrambleIn, at(100)).frame,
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
  const first = drawStartup(ready, body, scrambleIn, at(0));
  expect(first.frame.rows[0]?.runs.slice(-3)).toEqual([blank, divider, action]);
  const settled = drawStartup(first.change!.next, body, scrambleIn, at(550));
  expect(settled.change?.event).toBe("settled");
  expect(settled.frame).toBe(body);
});

test("covering an active startup ends it without replay on uncover", () => {
  const body = bar("First", "Second");
  const waiting = drawStartup(ready, body, "covered", at(0));
  expect(waiting).toEqual({ frame: body });
  const first = drawStartup(ready, body, scrambleIn, at(120));
  expect(first.change?.event).toBe("started");
  const covered = drawStartup(first.change!.next, bar(), "covered", at(200));
  expect(covered.change?.event).toBe("interrupted");
  expect(
    drawStartup(covered.change!.next, body, scrambleIn, at(300)).frame,
  ).toBe(body);
});

test("a first disabled presentation spends this session's startup", () => {
  const body = bar("Stays steady");
  const observed = drawStartup(ready, body, "disabled", at(0));
  expect(observed.change?.event).toBe("disabled");
  expect(
    drawStartup(observed.change!.next, body, scrambleIn, at(50)).frame,
  ).toBe(body);
});

test("the same erase can run without a cursor", () => {
  const scene = glyphPicture(bar("A  B"), {
    ...scrambleIn.glyphs,
    exit: glyphEffect(backspace),
  });
  const [cue] = choreograph(scene.picture, cellPicture(bar()).picture, 13).cues;
  const frame = scene.paint([
    { phase: "moving", section: cue!.section, cue: cue!, progress: 0.75 },
  ]);
  expect(textOf(frame)).toBe("A   ");
});

const play = (
  animation: GlyphAnimation,
  body = bar("First label", "Last label"),
  lane: "pane" | "statusline" = "statusline",
) => {
  let state: Startup = { ...ready, lane };
  return (ms: number, live = body) => {
    const { frame, change } = drawStartup(state, live, animation, at(ms));
    if (change) state = change.next;
    return frame;
  };
};

test.each([scrambleIn, typeIn])(
  "the first control stays live in both terminals through a silent interval and wakes on the original cue %#",
  (animation) => {
    const control = (key: string, text: string) => ({
      text,
      [partKey]: { kind: "body" as const, key },
      link: actionTarget([{ verb: VERB_COPY, args: [text] }], undefined, {
        name: key,
        gestures: {},
      }),
    });
    const body = (value: string) =>
      barOf(
        [control("later", "↗")],
        [control("later", "界"), control("now", value)],
      );
    const draw = play(
      {
        ...animation,
        schedule: (sections, seed) => {
          const fit = animation.schedule(sections, seed);
          return (current) => {
            const plan = fit(current);
            return {
              ...plan,
              duration: 1300,
              cues: plan.cues.map((cue) =>
                cue.section.key === "later"
                  ? { ...cue, start: 950, impact: 1300, end: 1300 }
                  : { ...cue, impact: 350, end: 350 },
              ),
            };
          };
        },
      },
      body("12"),
    );
    const publish = publishingFrames(TEST_SIGNER);
    draw(0);
    expect(draw(350).nextChange).toBeCloseTo(0.95);
    const updated = body("23");
    expect(draw(400, { ...updated, nextChange: 0.45 }).nextChange).toBe(0.45);
    const held = publish(draw(610, updated));
    expect(held.nextChange).toBeCloseTo(0.95);
    const link = held.rows[1]!.runs.at(-1)!.link!;
    expect(TEST_SIGNER.openLink(link)).toMatchObject({ kind: "ok" });
    expect(
      held.rows.flatMap((row) => row.runs.filter((run) => run.link)),
    ).toHaveLength(1);
    const ansi = asStatusText(composeBar(held))!;
    expect(ansi).toContain(link);
    const plain = decodeAnsi(ansi).plain.split("\n");
    expect(plain).toHaveLength(2);
    expect(cellLen(plain[1]!)).toBe(4);
    expect(plain[1]).toMatch(/23$/);
    expect(plain.join("")).not.toMatch(/[界↗]/);

    const press = (column: number) =>
      touchOf(hitMapOf(held), 2, {
        kind: "press",
        at: { column, row: 2 },
        gesture: { button: "left", modifiers: new Set() },
      });
    expect(press(2)?.press?.link).toBeUndefined();
    expect(press(3)).toMatchObject({ hit: { action: "now" }, press: { link } });
    expect(draw(949).nextChange).toBeCloseTo(0.95);
    expect(draw(950).nextChange).toBeCloseTo(0.95);
    expect(draw(1080).nextChange).toBeCloseTo(1.08);
    expect(draw(1300, updated)).toBe(updated);
    expect(draw(1400).nextChange).toBe(Infinity);
  },
);

test("reversing the stagger and changing the glyphs are independent choices", () => {
  for (const { glyphs } of [scrambleIn, typeIn]) {
    const forward = play({ schedule: scrambleIn.schedule, glyphs });
    const backward = play({ schedule: typeIn.schedule, glyphs });
    for (const draw of [forward, backward]) {
      const first = textOf(draw(0));
      expect(first.includes("█▓▒░")).toBe(glyphs === typeIn.glyphs);
    }
    const left = textOf(forward(650));
    const right = textOf(backward(650));
    expect(left).toContain("First label");
    expect(left).not.toContain("Last label");
    expect(right).toContain("Last label");
    expect(right).not.toContain("First label");
    for (const draw of [forward, backward]) {
      expect(draw(1299).motion).toBe("moves");
      expect(draw(1300).nextChange).toBe(Infinity);
    }
  }
});

test.each([scrambleIn, typeIn])(
  "skipped frames preserve glyphs and deadlines %#",
  (animation) => {
    const sparse = play(animation);
    const dense = play(animation);
    for (let ms = 0; ms <= 1300; ms += 20) {
      const frame = dense(ms);
      if (ms % 260 === 0) expect(sparse(ms)).toEqual(frame);
    }
  },
);

test.each([scrambleIn, typeIn])(
  "the terminal painters keep their own fitted rows, styles, seams and actions with either entrance %#",
  (animation) => {
    const badge = { kind: "body", key: "badge" } as const;
    const target = { kind: "body", key: "control" } as const;
    const link = actionTarget(
      [{ verb: VERB_COPY, args: ["mark"] }],
      undefined,
      {
        name: "copy",
        gestures: {},
      },
    );
    const styled = {
      text: "界é",
      [partKey]: badge,
      fg: "#234567",
      attrs: ["bold"] as const,
    };
    const continuation = { text: "letters", [partKey]: badge };
    const seam = {
      text: "\ue0b0",
      fg: "#234567",
      bg: "#145678",
      [partKey]: { kind: "join", left: "badge", right: "control" } as const,
    };
    const control = { text: "copy", [partKey]: target, link, bg: "#145678" };
    const wide = barOf([styled, continuation, seam, control]);
    const narrow = barOf([styled], [continuation], [seam, control]);
    const statusline = play(animation, narrow);
    const pane = play(animation, wide, "pane");
    const publish = publishingFrames(TEST_SIGNER);
    const direct = publish(wide);
    for (const ms of [0, 350, 650, 1300]) {
      const wrapped = publish(statusline(ms));
      const inline = publish(pane(ms));
      const status = asStatusText(composeBar(wrapped))!;
      const terminal = paint(composeBar(inline), 1);
      const lines = decodeAnsi(status).plain.split("\n");
      expect(lines).toHaveLength(3);
      expect(lines[1]!.trim()).not.toBe("");
      expect(lines[2]!.startsWith(seam.text)).toBe(true);
      expect(status).toContain(direct.rows[0]!.runs.at(-1)!.link!);
      expect(terminal.bytes).toContain(composeBar(inline).trimEnd());
      expect(inline.rows[0]!.runs[0]).toMatchObject({
        fg: styled.fg,
        attrs: styled.attrs,
      });
      expect(wrapped.rows[2]!.runs[0]).toEqual(
        publish(narrow).rows[2]!.runs[0],
      );
      expect(inline.rows[0]!.runs[2]).toEqual(direct.rows[0]!.runs[2]);
      // Scramble seeds include the fitted column. Assert the motion on
      // each surface without asking different positions for the same noise.
      for (const shown of [lines[2]!, textOf(inline).split(seam.text)[1]!]) {
        expect(shown.includes("█")).toBe(animation === typeIn && ms < 540);
        expect(shown.endsWith("copy")).toBe(
          ms >= (animation === typeIn ? 540 : 1300),
        );
      }
      const hits = hitMapOf(inline);
      expect(hits).toEqual(hitMapOf(direct));
      expect(hitAt(hits, 1, { row: 1, column: 11 })?.action).toBeUndefined();
      expect(hitAt(hits, 1, { row: 1, column: 12 })?.action).toBe("copy");
    }
  },
);

test("a refit keeps the beat of each repeated placement and its current text", () => {
  const initial = bar("界é label", "界é label");
  const draw = play(typeIn, initial);
  draw(0);
  const [first, second] = initial.rows[0]!.runs;
  const wrapped = barOf([{ ...second!, text: "Updated" }], [first!]);
  const moving = draw(650, wrapped);
  expect(textOf(moving).split("\n")[0]).toBe("Updated");
  expect(textOf(moving).split("\n")[1]).toMatch(/^界é.*█/u);
  expect(draw(1300, wrapped)).toBe(wrapped);
});

test("switching renderers spends an admission even before its first receipt", () => {
  const fresh = { kind: "admitted", seed: 13 } as const;
  const pane = selectStartup(fresh, "pane");
  expect(selectStartup(pane, "pane")).toBe(pane);
  const switched = selectStartup(pane, "statusline");
  expect(selectStartup(switched, "pane").kind).toBe("finished");
  expect(selectStartup(fresh, null).kind).toBe("finished");
});

test("a fresh window admits one assembly on presentation, and honors Startup off", () => {
  const initial = selectStartup({ kind: "admitted", seed: 7 }, "window");
  const frame = bar("Live");
  const sample = (startupAnimation: "auto" | "off") =>
    startupViewOf("webkit", { transitions: true, startupAnimation }, false);
  expect(drawStartup(initial, frame, "passive", at(0)).change).toBeUndefined();
  const { change } = drawStartup(initial, frame, sample("auto"), at(1));
  expect(change).toMatchObject({
    from: { lane: "window", seed: 7 },
    event: "started",
  });
  expect(
    drawStartup(change!.next, frame, sample("auto"), at(2)).change,
  ).toBeUndefined();
  expect(drawStartup(initial, frame, sample("off"), at(1)).change?.event).toBe(
    "disabled",
  );
});
