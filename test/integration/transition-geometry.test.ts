import { buildRig } from "../helpers/rig";
import { panelRows } from "../../src/bar-window/panel-rows";
import { revealSignal } from "../../src/bar-window/motion";
import { motionOf } from "../../src/render/part";
import { placementOfKeyScope } from "../../src/config/placement-identity";
import { changes as compare, placementsOf } from "../../src/render/sections";
import { inPixels, pictureOf, solid } from "../../src/render/picture";
import { movingFront, pointBurst, swarmOf } from "../../src/render/launch";
import { simulate } from "../../src/render/particles";
import { choreograph, sample } from "../../src/render/choreography";
import { textOf } from "../../src/render/frame";

const source = `{
  segments: {
    badge: { template: 'é{{ link "https://example.org/" "界" }}', bg: '#a42460' },
    prose: { template: 'a longer line that will wrap here', bg: '#387484' },
  },
  root: { v: [{h: [{seg:"badge", id:"a"}, {seg:"badge", id:"b"}, "prose"]}] }
}`;

const custom = (key: string) =>
  !placementOfKeyScope(key)?.id.startsWith("candybar.");

test("both launches leave the fitted bar, with one fracture per occupied tile", () => {
  const { frame } = buildRig({ source }).draw({
    opts: { width: 18, padding: 1, endcaps: "powerline" },
  });
  const bar = inPixels(pictureOf(panelRows(frame)), ({ box }) => ({
    x: box.x * 9.5,
    y: box.y * 23,
    w: box.w * 9.5,
    h: box.h * 23,
  }));
  const plan = choreograph(bar, bar, 15);
  const cues = plan.cues.filter((c) => c.kind === "exit");
  const owners = new Map(cues.map((c) => [swarmOf(c), c.section]));
  const front = cues.flatMap(movingFront);
  const visible = bar.lines.flat().filter(solid);
  expect(front.reduce((sum, { tile }) => sum + tile.w * tile.h, 0)).toBeCloseTo(
    visible.reduce((sum, { box }) => sum + box.w * box.h, 0),
  );
  expect(
    front.every((p) =>
      visible.some(
        ({ box }) =>
          p.x >= box.x &&
          p.x < box.x + box.w &&
          p.y >= box.y &&
          p.y < box.y + box.h,
      ),
    ),
  ).toBe(true);
  const wrapped = cues.find((cue) => cue.section.boxes.length > 1)!;
  const from = (x: number) =>
    movingFront({ ...wrapped, origin: { x, y: 0 } }).sort(
      (a, b) => a.at - b.at,
    );
  const left = from(0),
    right = from(200);
  expect(left[0]!.x).toBeLessThan(right[0]!.x);
  expect(left[0]!.at).toBe(wrapped.impact);
  expect(left.at(-1)!.at).toBe(wrapped.end);
  const bursts = cues.flatMap((cue) => {
    const pieces = pointBurst(cue);
    expect(
      pieces.every(
        (p) =>
          p.at === cue.impact && p.x === pieces[0]!.x && p.y === pieces[0]!.y,
      ),
    ).toBe(true);
    expect(
      front.some(
        (p) =>
          p.swarm === swarmOf(cue) &&
          p.x === pieces[0]!.x &&
          p.y === pieces[0]!.y,
      ),
    ).toBe(true);
    return pieces;
  });
  const floor = bar.lines.length * 23;
  for (const launches of [front, bursts]) {
    const flight = simulate(launches, { floor });
    const particles = flight(wrapped.end + 170).particles;
    expect(
      particles.some((p) => p.y >= 0 && Math.abs(p.y - p.launch.y) > 23),
    ).toBe(true);
    expect(
      particles.some(
        (p) =>
          p.x > 0 &&
          p.x < 18 * 9.5 &&
          p.y > 0 &&
          !owners
            .get(p.launch.swarm)!
            .boxes.some(
              (b) =>
                p.x >= b.x && p.x < b.x + b.w && p.y >= b.y && p.y < b.y + b.h,
            ),
      ),
    ).toBe(true);
    expect(flight(plan.duration).done).toBe(true);
  }
});

test("a reflow hands off every fitted cell once, including shared dividers", () => {
  const rig = buildRig({ source });
  const draw = (width: number) =>
    pictureOf(
      panelRows(
        rig.draw({ opts: { width, padding: 1, endcaps: "powerline" } }).frame,
      ),
    );
  const wide = draw(64),
    narrow = draw(18);
  expect(narrow.lines.length).toBeGreaterThan(wide.lines.length);
  for (const [from, to] of [
    [wide, narrow],
    [narrow, wide],
  ] as const) {
    const plan = choreograph(from, to, 15);
    const boundaries = [
      0,
      ...plan.cues.map((c) => (c.kind === "exit" ? c.end : c.start)),
      plan.duration,
    ];
    for (const at of boundaries) {
      const occupied = new Set<string>();
      const painted = sample(plan, at)
        .solids.flatMap((s) => s.section.glyphs)
        .filter((g) => g.ink || g.paper);
      for (const g of painted) {
        for (let x = g.from; x < g.to; x++) {
          const cell = [g.row, x].join(",");
          expect(occupied.has(cell)).toBe(false);
          occupied.add(cell);
        }
      }
      if (at === 0 || at === plan.duration) {
        const picture = at === 0 ? from : to;
        const expected = picture.lines.flat().filter((g) => g.ink || g.paper);
        expect(
          expected.some(
            (g) => g.part?.kind === "join" && g.part.left && g.part.right,
          ),
        ).toBe(true);
        expect(new Set(painted)).toEqual(new Set(expected));
      }
    }
  }
});

test.each(["powerline", "plain"] as const)(
  "fitted %s joins, cell widths and independent links survive publication",
  (endcaps) => {
    const rig = buildRig({ source });
    for (const width of [18, 64]) {
      const { frame } = rig.draw({ opts: { width, padding: 1, endcaps } });
      const rows = panelRows(frame);
      const picture = pictureOf(rows);
      const placements = placementsOf(picture);
      const [a, b, prose] = [...placements.keys()].filter(custom);
      expect(
        [...placements.keys()]
          .filter(custom)
          .map((key) => placementOfKeyScope(key)?.id),
      ).toEqual(["a", "b", "prose"]);
      expect(
        picture.lines
          .map((line) => line.map((g) => g.text).join(""))
          .join("\n"),
      ).toBe(textOf(frame));
      expect(placements.get(prose!)!.boxes.length > 1).toBe(width === 18);
      for (const key of [a, b]) {
        const body = placements
          .get(key!)!
          .glyphs.filter((g) => g.part?.kind === "body");
        expect(
          body.map((g) => [g.text, g.to - g.from, g.run.clickable]),
        ).toEqual([
          [" ", 1, false],
          ["é", 1, false],
          ["界", 2, true],
          [" ", 1, false],
        ]);
        expect(body[0]?.ink).toBeUndefined();
        expect(body[0]?.paper).toBe("#a42460");
      }
      const shared = placements
        .get(a!)!
        .glyphs.filter((g) => g.part?.kind === "join" && g.part.right === b);
      // At 18 columns the plain separator pushes the second badge to the
      // next line. The join must not bridge that physical break.
      const expected =
        endcaps === "powerline" ? "\ue0b0" : width === 18 ? "" : " | ";
      expect(shared.map((g) => g.text).join("")).toBe(expected);
      for (const g of shared) expect(placements.get(b!)!.glyphs).toContain(g);
      expect(
        placementsOf(pictureOf(JSON.parse(JSON.stringify(rows)))).size,
      ).toBe(0);
    }
  },
);

test.each([false, true])(
  "a fitted web signal follows globals.nativeTransitions = %s across repeated labels",
  (transitions) => {
    const rig = buildRig({
      source: `{
        globals: { nativeTransitions: ${transitions} },
        segments: { check: { template: '{{ webSignal "tests" "1" }}Tests' } },
        root: { h: [{seg: "check", id: "a"}, {seg: "check", id: "b"}] },
      }`,
    });
    const rows = panelRows(rig.draw().frame);
    const signals = new Set<string>();
    for (const run of rows.flatMap((row) => row.runs)) {
      const reading = motionOf(run);
      if (!reading?.signal) continue;
      signals.add(placementOfKeyScope(reading.key)!.id);
      expect(reading.signal).toEqual({ name: "tests", value: "1" });
      expect(revealSignal({ name: "tests", value: "0" }, reading)).toBe(
        transitions,
      );
    }
    expect(signals).toEqual(new Set(["a", "b"]));
    rig.dispose();
  },
);

test.each([
  ['"failed" "healthy"', "one or more effects"],
  ['"failed" "failed" "flash"', "two different states"],
  ['"failed" "healthy" "shake"', 'Unknown webSignal effect "shake"'],
])("bad recovery %s reports its mistake and leaves adjacent readings intact", (rule, message) => {
  const rig = buildRig({
    source: `{
      segments: {
        check: { template: '{{ webSignal "deploy" "failed" ${rule} }}Deploy' },
        other: { template: "Server ready" },
      },
      root: { h: ["check", "other"] },
    }`,
  });
  try {
    const { frame, warnings } = rig.draw();
    expect(textOf(frame)).toContain("Server ready");
    expect(warnings).toContainEqual(expect.objectContaining({ kind: "segment", message: expect.stringContaining(message) }));
  } finally {
    rig.dispose();
  }
});

test("the same fitted label follows its current owner and link", () => {
  const rig = buildRig({
    source: `{
      globals: { nativeTransitions: false },
      variables: {
        second: { kind: "input", path: "second", type: "boolean", default: false },
        target: { kind: "input", path: "target", type: "string", default: "" },
      },
      segments: {
        one: { when: '{{ not .second }}', template: '{{ link .target "Go" }}' },
        two: { when: '{{ .second }}', template: '{{ link .target "Go" }}' },
      },
      root: { h: ["one", "two"] },
    }`,
  });
  // Change only ownership, then only the destination.
  for (const [name, path] of [
    ["one", "a"],
    ["two", "a"],
    ["two", "b"],
  ] as const) {
    const target = "https://example.org/" + path;
    const { frame } = rig.draw({
      payload: { session_id: rig.sessionId, second: name === "two", target },
    });
    const keys = [...placementsOf(pictureOf(panelRows(frame))).keys()];
    expect(
      keys.filter(custom).map((key) => placementOfKeyScope(key)?.id),
    ).toEqual([name]);
    const go = frame.rows
      .flatMap((row) => row.runs)
      .find((run) => run.text === "Go");
    expect(go?.link).toBe(target);
  }
  rig.dispose();
});

test("same-space replacement, translation and resize use placement identity independently", () => {
  const draw = (input: string) =>
    pictureOf(
      panelRows(
        buildRig({ source: input }).draw({ opts: { endcaps: "plain" } }).frame,
      ),
    );
  const changes = [
    ...compare(
      placementsOf(draw(source)),
      placementsOf(
        draw(source.replace('id:"a"', 'id:"new"').replace("é", "wide")),
      ),
    ),
  ].filter((c) => custom(c.key));
  expect(changes.map((c) => [placementOfKeyScope(c.key)?.id, c.kind])).toEqual([
    ["a", "removed"],
    ["b", "retained"],
    ["prose", "retained"],
    ["new", "added"],
  ]);
  expect(changes[1]).toMatchObject({ moved: true, resized: true });
  expect(changes[2]).toMatchObject({ moved: true, resized: false });
});

test("painted blanks, transparent gaps and accents across a link boundary", () => {
  const run = { attrs: [], clickable: false, fg: "#ee0000" };
  const [line] = pictureOf([
    {
      runs: [
        { ...run, text: "a" },
        { ...run, text: "\u0301", clickable: true },
        { ...run, text: " " },
        { ...run, text: " ", underline: "single", underlineColor: "#0033ff" },
        { ...run, text: " ", attrs: ["reverse"] },
      ],
    },
  ]).lines;
  expect(line!.map(({ text, ink, paper }) => [text, ink, paper])).toEqual([
    ["a", "#ee0000", undefined],
    ["\u0301", "#ee0000", undefined],
    [" ", undefined, undefined],
    [" ", "#0033ff", undefined],
    [" ", undefined, "#ee0000"],
  ]);
  expect(line![1]).toMatchObject({ from: 1, to: 1, run: { clickable: true } });
});

test.each([
  ["tests", []],
  ["typo", ['webTrace "result": missing webSignal "typo"']],
] as const)("webTrace resolves %s across rows and warns once per placement", (target, expected) => {
  const rig = buildRig({
    source: `{
      segments: {
        result: { template: '{{ webTrace "7" "${target}" "pass" }}Test result' },
        status: { template: '{{ webSignal "tests" "1" }}Passed' },
      },
      root: { v: ["result", "status"] },
    }`,
  });
  try {
    const { warnings } = rig.draw({ opts: { width: 6 } });
    expect(warnings.filter((w) => w.kind === "trace").map((w) => w.message)).toEqual(expected);
  } finally {
    rig.dispose();
  }
});
