import { partKey } from "../../src/render/part";
import { inPixels, pictureOf } from "../../src/render/picture";
import {
  fitMaterial,
  segment,
  type Layout,
} from "../../src/window-app/shatter-layout";
import {
  exitStyles,
  entryStyles,
  menuStyle,
} from "../../src/window-app/shatter-style";
import {
  glow,
  shatterMotion,
  type VisibleSegment,
} from "../../src/window-app/shatter-motion";

function physicalMotion(from: Layout, to: Layout, seed: number) {
  const motion = shatterMotion(from, to, seed);
  function physical(segment: VisibleSegment) {
    if (segment.kind !== "physical") throw Error("Expected a physical segment");
    return segment;
  }
  return {
    dispose: motion.dispose,
    sample(time: number) {
      const frame = motion.sample(time);
      return {
        ...frame,
        outgoing: frame.outgoing.map(physical),
        incoming: frame.incoming.map(physical),
      };
    },
  };
}

function label(x = 0, y = 30, group = String(x) + "/" + y) {
  return segment(
    group,
    { x, y, w: 90, h: 30 },
    Array.from({ length: 30 }, () => ({ left: x, right: x + 90 })),
    813,
  );
}

test("a live label keeps the cut material until its fit or seed changes", () => {
  const width = Array.from({ length: 30 }, () => 1);
  const status = (text: string) =>
    inPixels(
      pictureOf([
        {
          runs: [{ text, [partKey]: { kind: "body" as const, key: "meter" } }],
        },
      ]),
      ({ from, to }) => ({ x: from * 10, y: 0, w: (to - from) * 10, h: 30 }),
    );
  const first = fitMaterial(status("12%"), width, 813);
  const refresh = fitMaterial(status("13%"), width, 813, first);
  expect(first.segments).toHaveLength(1);
  expect(refresh.segments).toBe(first.segments);
  expect(refresh.labels[0]!.glyphs.map((g) => g.text).join("")).toBe("13%");
  expect(fitMaterial(status("100%"), width, 813, refresh).segments).not.toBe(
    first.segments,
  );
  expect(fitMaterial(status("13%"), width, 2, refresh).segments).not.toBe(
    first.segments,
  );
});

test("prepending a menu shares the meter's cuts but keeps each side's lettering", () => {
  const grid = Array.from({ length: 30 }, () => 1);
  const row = (key: string, text: string) => ({
    runs: [{ text, [partKey]: { kind: "body" as const, key } }],
  });
  const project = (rows: ReturnType<typeof row>[]) =>
    inPixels(pictureOf(rows), ({ row, from, to }) => ({
      x: from * 10,
      y: (row + 1 - rows.length) * 30,
      w: (to - from) * 10,
      h: 30,
    }));
  const open = fitMaterial(
    project([row("menu", "Go"), row("meter", "13%")]),
    grid,
    813,
  );
  const closed = fitMaterial(project([row("meter", "12%")]), grid, 813, open);
  expect(closed.segments).toHaveLength(1);
  expect(closed.segments[0]).toBe(open.segments[1]);
  expect(closed.labels[0]!.glyphs.map((g) => g.text).join("")).toBe("12%");
  expect(open.labels[1]!.glyphs.map((g) => g.text).join("")).toBe("13%");
});

test("two controls have one slow first gap even if one spans two lines", () => {
  const row = [label(0, 0, "wrap"), label(0, 30, "wrap"), label(90)];
  const motion = shatterMotion([], row, 813, { exit: "scan", entry: "scan" });
  try {
    const begun = (seconds: number) =>
      motion
        .sample(seconds)
        .incoming.map((part) => part.kind === "surface" && part.progress >= 0);
    const [first, wrapped, other] = begun(0.195);
    expect(first).toBe(wrapped);
    expect(first).not.toBe(other);
    expect(begun(0.21)).toEqual([true, true, true]);
  } finally {
    motion.dispose();
  }
});

test("a wrapped control breaks together and its inscription waits for the last attachment", () => {
  const outgoing = [
    label(0, 0, "wrap"),
    label(0, 30, "wrap"),
    label(90),
    label(180),
  ];
  const incoming = [label(180, 30, "both"), label(0, 0, "both"), label(300)];
  const motion = physicalMotion(outgoing, incoming, 813);
  try {
    // During the second press, only the first label has broken away.
    const early = motion.sample(0.25);
    expect(
      early.outgoing.map((s) => s.pieces.some((p) => p.phase === "attached")),
    ).toEqual([true, true, true, false]);
    expect(early.incoming[0]!.lettering).toBeUndefined();
    const flight = motion.sample(0.65);
    expect(
      flight.outgoing.every((s) =>
        s.pieces.every((p) => p.phase !== "attached"),
      ),
    ).toBe(true);
    expect(flight.incoming[0]!.lettering).toEqual(
      flight.incoming[1]!.lettering,
    );
    const landing = motion.sample(1.16).incoming.slice(0, 2);
    expect(landing.filter((s) => s.capturedAt !== undefined)).toHaveLength(1);
    for (const s of landing) expect(s.lettering?.resolved).toBe(0);
    const final = motion.sample(4);
    expect(final.idle).toBe(true);
    expect(
      final.incoming.every((s) =>
        s.pieces.every((p) => p.phase === "attached"),
      ),
    ).toBe(true);
    expect(final.incoming[0]!.capturedAt).not.toBe(
      final.incoming[1]!.capturedAt,
    );
  } finally {
    motion.dispose();
  }
});

test("a vacant socket can assemble while another segment is still loaded", () => {
  const motion = physicalMotion(
    [label(), label(90), label(180)],
    [label(270)],
    813,
  );
  try {
    const frame = motion.sample(0.12);
    expect(
      frame.outgoing.some((s) => s.pieces.every((p) => p.phase === "attached")),
    ).toBe(true);
    expect(
      frame.incoming[0]!.pieces.some((p) => p.phase === "approaching"),
    ).toBe(true);
  } finally {
    motion.dispose();
  }
});

test("a pressed label launches and tumbles, lettering cycles throughout capture then resolves", () => {
  const motion = physicalMotion([label()], [label()], 813);
  try {
    expect(motion.sample(0.09).outgoing[0]!.strain).toBeGreaterThan(0.5);
    const early = motion.sample(0.25);
    expect(
      early.outgoing[0]!.pieces.some(
        (p) => p.phase === "free" && p.spin !== 0 && p.y < 0,
      ),
    ).toBe(true);
    const later = motion.sample(0.35).incoming[0]!;
    expect(later.lettering!.draw).toBeGreaterThan(
      early.incoming[0]!.lettering!.draw,
    );
    expect(later.capturedAt).toBeUndefined();
    expect(later.lettering!.resolved).toBe(0);
    const caught = motion.sample(1.05).incoming[0]!;
    expect(caught.capturedAt).toBeDefined();
    const temperatures = caught.pieces.map((piece) => {
      if (piece.phase !== "attached" || !piece.landing)
        throw Error("Missing the incoming velocity at capture");
      expect(piece.landing.flightSeconds).toBeGreaterThan(0);
      return glow(1, 0, piece);
    });
    expect(Math.max(...temperatures)).toBeGreaterThan(
      Math.min(...temperatures),
    );
    expect(caught.lettering!.resolved).toBeGreaterThan(0);
    expect(caught.lettering!.resolved).toBeLessThan(1);
    const end = motion.sample(2.6);
    expect(end.idle).toBe(true);
    expect(end.incoming[0]!.lettering).toBeUndefined();
  } finally {
    motion.dispose();
  }
});

test("landing converts relative motion to light and the support conducts it away", () => {
  const piece = {
    phase: "attached" as const,
    x: 0,
    y: 0,
    spin: 0,
    angle: 0,
    velocity: { x: 0, y: 0 },
    since: 1,
    landing: { flightSeconds: 0.5, speedSquared: 100 ** 2 },
  };
  const initial = 0.5 * Math.exp(-0.5 * (1.32 + 0.76)) + 0.05;
  expect(glow(1, 0, piece)).toBeCloseTo(initial);
  expect(glow(1, 0.1, piece)).toBeCloseTo(initial * Math.exp(-0.358));
  expect(glow(1, 1, piece)).toBe(0);
});

test("120 evenly spaced refreshes show successive accepted poses during flight", () => {
  const motion = physicalMotion([label()], [label()], 813);
  try {
    // A draw exactly on a boundary shows the preceding pose. The first
    // refresh shows the initial picture, then each refresh advances a tick.
    let previous: number | undefined;
    for (let i = 0; i < 120; i++) {
      const frame = motion.sample((i + 1) / 120);
      expect(Math.round(frame.time * 120)).toBe(i);
      const piece = frame.outgoing[0]!.pieces[0]!;
      if (i >= 24 && i < 60) expect(piece.y).not.toBe(previous);
      previous = piece.y;
    }
  } finally {
    motion.dispose();
  }
});

test("refresh rate, repeated frames and missed frames preserve elapsed motion", () => {
  function play(hz: number, rate: number) {
    const motion = physicalMotion([label()], [label()], 813);
    try {
      // Start 10 µs off the step boundary. Truncating each delta would
      // lose enough time over the second to miss the last step.
      const at = (i: number) => motion.sample(0.00001 + (rate * i) / hz);
      for (let i = 0; i < hz / rate; i++) at(i);
      const end = at(hz / rate);
      expect(Math.round(end.time * 120)).toBe(120);
      expect(at(hz / rate)).toEqual(end);
      return end;
    } finally {
      motion.dispose();
    }
  }
  const once = play(1, 1);
  expect(play(120, 1)).toEqual(once);
  expect(play(60, 1)).toEqual(once);
  expect(play(120, 0.5)).toEqual(once);
});

test("a dense bar has deterministic poses at fractional ticks and a distinct throw per seed", () => {
  const rows = Array.from({ length: 24 }, (_, i) =>
    label((i % 6) * 90, (Math.floor(i / 6) - 2) * 30),
  );
  function play(seed: number, times: number[]) {
    const motion = physicalMotion(rows, rows, seed);
    try {
      times.forEach(motion.sample);
      const shot = motion
        .sample(75.5 / 120)
        .outgoing.flatMap((s) => s.pieces.filter((p) => p.phase === "free"));
      expect(shot.length).toBeGreaterThan(50);
      if (times.length) expect(motion.sample(10).idle).toBe(true);
      return shot.map((p) => [p.x, p.y, p.angle]);
    } finally {
      motion.dispose();
    }
  }
  const once = play(813, []);
  expect(play(813, [0.013, 0.21, 0.405, 0.55, 75.1 / 120])).toEqual(once);
  expect(play(814, [])).not.toEqual(once);
});

test("each menu round shows every departure and arrival, then mixes individual controls", () => {
  function passes(seed: number) {
    return Array.from({ length: 14 }, (_, i) => menuStyle(seed, i));
  }
  const turns = passes(813);
  expect(turns).toEqual(passes(813));
  expect(turns).not.toEqual(passes(814));
  for (const first of [0, 7]) {
    const round = turns.slice(first, first + 6);
    expect(new Set(round.map((p) => p.exit))).toEqual(new Set(exitStyles));
    expect(new Set(round.map((p) => p.entry))).toEqual(new Set(entryStyles));
    expect(turns[first + 6]).toEqual({ exit: "random", entry: "random" });
  }
});

test("every pair clears the label before replacing it and hands back a settled bar", () => {
  for (const exit of exitStyles)
    for (const entry of entryStyles) {
      const row = [label()];
      const motion = shatterMotion(row, row, 813, { exit, entry });
      try {
        const start = motion.sample(0);
        expect(start.clearance[0]).toBeUndefined();
        let before = start;
        let current = start;
        for (
          let tick = 1;
          current.clearance[0] === undefined && tick <= 120;
          tick++
        ) {
          before = current;
          current = motion.sample(tick / 120);
        }
        const clear = current.clearance[0]!;
        expect(clear).toBeGreaterThan(before.time);
        const next = before.incoming[0]!;
        expect(before.idle).toBe(false);
        expect(next.lettering).toBeUndefined();
        if (next.kind === "surface") {
          expect(next.effect).toBe(entry);
          expect(next.progress).toBeLessThan(0);
        } else {
          expect(entry).toBe("assemble");
          expect(next.pieces.every((p) => p.phase === "waiting")).toBe(true);
        }
        const depart = before.outgoing[0]!;
        expect(depart.kind === "surface" ? depart.effect : "shatter").toBe(
          exit,
        );
        const building = motion.sample(clear + 0.12);
        expect(building.incoming[0]!.lettering).toBeDefined();
        const final = motion.sample(5);
        expect(final.idle).toBe(true);
        expect(final.incoming[0]!.lettering).toBeUndefined();
      } finally {
        motion.dispose();
      }
    }
});

test("a burn clears its footprint before the plume dies, even when no pieces are cut", () => {
  const { box, group, rows } = label();
  const patch = {
    box,
    group,
    rows,
    get pieces(): never {
      throw Error("Surface requested chips");
    },
  };
  const motion = shatterMotion([patch], [patch], 813, {
    exit: "burn",
    entry: "teleport",
    scramble: false,
  });
  try {
    const crossing = motion.sample(0.55);
    expect(crossing.clearance[0]).toBeCloseTo(0.46, 2);
    const out = crossing.outgoing[0]!,
      into = crossing.incoming[0]!;
    if (out.kind !== "surface" || into.kind !== "surface")
      throw Error("Expected surfaces");
    expect(out.progress).toBeGreaterThan(out.clearAt);
    expect(out.progress).toBeLessThan(1);
    expect(into.progress).toBeGreaterThan(0);
    expect(into.lettering).toBeUndefined();
    expect(motion.sample(1.06).idle).toBe(false);
    expect(motion.sample(1.2).idle).toBe(true);
  } finally {
    motion.dispose();
  }
});

test.each(["outgoing", "incoming"] as const)(
  "a fire reaches the shared chevron on the %s side",
  (side) => {
    const seam = Array.from({ length: 30 }, (_, i) => 80 + Math.min(i, 29 - i));
    const left = segment(
      "first",
      { x: 0, y: 0, w: 96, h: 30 },
      seam.map((right) => ({ left: 0, right })),
      1,
    );
    const right = segment(
      "second",
      { x: 80, y: 0, w: 80, h: 30 },
      seam.map((left) => ({ left, right: 160 })),
      1,
    );
    const row = [left, right];
    const motion = shatterMotion(
      side === "outgoing" ? row : [],
      side === "incoming" ? row : [],
      813,
      { exit: "burn", entry: "burn" },
    );
    try {
      const states = motion.sample(0.4)[side];
      const [a, b] = states.map((s) => {
        if (s.kind !== "surface") throw Error("Expected fire");
        return s;
      });
      const i = a!.progress < b!.progress ? 0 : 1;
      const [x, y, other] = (i === 0 ? a! : b!).ignition;
      const box = row[i]!.box;
      expect(other).toBe(-1);
      expect(box.x + x * box.w).toBeCloseTo(
        seam[Math.floor(y * box.h)]! + (i === 0 ? -0.5 : 0.5),
      );
    } finally {
      motion.dispose();
    }
  },
);

test("seeded mixed passes keep wrapped spans together and seek to the same picture", () => {
  const row = Array.from({ length: 10 }, (_, i) =>
    label(90 * Math.floor(i / 2), 30 * (i % 2), String(Math.floor(i / 2))),
  );
  function take(times: number[]) {
    const motion = shatterMotion(row, row, 813, {
      exit: "random",
      entry: "random",
    });
    try {
      times.forEach(motion.sample);
      return motion.sample(0.7);
    } finally {
      motion.dispose();
    }
  }
  const frame = take([]);
  expect(take([0.07, 0.29, 0.32])).toEqual(frame);
  for (const side of [frame.outgoing, frame.incoming]) {
    const styles = side.map((s) => (s.kind === "surface" ? s.effect : s.kind));
    expect(new Set(styles).size).toBeGreaterThan(1);
    for (let i = 0; i < styles.length; i += 2)
      expect(styles[i]).toBe(styles[i + 1]);
  }
});
