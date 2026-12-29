import { shatterMotion } from "../../src/window-app/shatter-motion";
import { segment } from "../../src/window-app/shatter-layout";

function bar() {
  return [0, 30].map((y, i) =>
    segment(
      "wrapped",
      { x: 0, y, w: i ? 64 : 90, h: 30 },
      Array.from({ length: 30 }, () => ({ left: 0, right: i ? 64 : 90 })),
      813,
    ),
  );
}
// Sample inside each interval, away from host clock rounding.
const atTick = (tick: number) => (tick + 0.5) / 120;

// At 120 Hz, 150 ms per gap gives 24 ticks at 0.75× and 2.25 at 8×.
// Each sequence rounds the cumulative time across the quadratic ramp.
const eight = [0, 24, 43, 54, 62, 66, 69, 71];
const five = [0, 24, 36, 40, 42];
test.each([
  { name: "replacement", exit: eight, entry: five },
  { name: "exit alone", exit: five, entry: [] },
  { name: "entry alone", exit: [], entry: eight },
])("$name accelerates each wave independently", ({ exit, entry }) => {
  const row = (count: number, y: number) =>
    Array.from({ length: count }, (_, i) =>
      segment(
        String(i),
        { x: 30 * i, y, w: 30, h: 30 },
        Array.from({ length: 30 }, () => ({
          left: 30 * i,
          right: 30 * i + 30,
        })),
        813,
      ),
    );
  // Separate footprints leave both waves free to start at tick zero.
  const motion = shatterMotion(
    row(exit.length, 0),
    row(entry.length, 60),
    813,
    { exit: "scan", entry: "scan" },
  );
  try {
    const frames = [motion.sample(0)];
    const last = Math.max(...exit, ...entry);
    for (let tick = 1; tick <= last; tick++) {
      frames.push(motion.sample(atTick(tick)));
    }
    const starts = (side: "outgoing" | "incoming") =>
      frames[0]![side]
        .map((_, i) =>
          frames.findIndex((frame) => {
            const part = frame[side][i]!;
            return part.kind === "surface" && part.progress >= 0;
          }),
        )
        .sort((a, b) => a - b);
    expect(starts("outgoing")).toEqual(exit);
    expect(starts("incoming")).toEqual(entry);
  } finally {
    motion.dispose();
  }
});

test.each([
  { exit: "shatter" as const, duration: 12 },
  { exit: "scramble" as const, duration: 108 },
])(
  "$exit releases the next wave on the last clearance tick",
  ({ exit, duration }) => {
    // A one-piece label needs no propagation after the press. Six starts
    // end at tick 52, where adding two decimal times can cost a full tick.
    const label = (left: number, w: number) =>
      segment(
        String(left),
        { x: left, y: 0, w, h: 1 },
        [{ left, right: left + w }],
        813,
      );
    const motion = shatterMotion(
      Array.from({ length: 6 }, (_, x) => label(x, 1)),
      [label(0, 6)],
      813,
      { exit, entry: "scan" },
    );
    try {
      const before = motion.sample(atTick(52 + duration - 1));
      expect(before.incoming[0]).toMatchObject({ progress: -1 });
      const handoff = motion.sample(atTick(52 + duration));
      expect(handoff.incoming[0]).toMatchObject({ progress: 0 });
      if (exit === "scramble")
        expect(handoff.outgoing).toContainEqual(
          expect.objectContaining({ progress: 1, lettering: undefined }),
        );
    } finally {
      motion.dispose();
    }
  },
);

test("a refresh on an exact boundary retains the last complete step", () => {
  const motion = shatterMotion(bar(), [], 813);
  try {
    const boundary = motion.sample(0.025);
    expect(boundary.time).toBe(2 / 120);
    expect(motion.sample(0.025)).toEqual(boundary);
    const after = motion.sample(0.025001);
    expect(after.time).toBe(3 / 120);
    expect(after.outgoing).not.toEqual(boundary.outgoing);
  } finally {
    motion.dispose();
  }
});

test("the last span starts letter resolution and both spans stay seated while the letters finish", () => {
  const motion = shatterMotion([], bar(), 813);
  try {
    const spans = (time: number) =>
      motion.sample(time).incoming.map((part) => {
        if (part.kind !== "physical") throw Error("Expected assembling pieces");
        return part;
      });
    const before = spans(atTick(98));
    expect(before[0]!.capturedAt).toBeDefined();
    expect(before[1]!.capturedAt).toBeUndefined();
    const landing = spans(atTick(99));
    expect(landing[1]!.capturedAt).toBe(99 / 120);
    expect(landing.map((part) => part.lettering?.resolved)).toEqual([0, 0]);
    const resolving = spans(atTick(125));
    expect(resolving[0]!.lettering!.resolved).toBeGreaterThan(0);
    expect(resolving[0]!.lettering).toEqual(resolving[1]!.lettering);
    const end = motion.sample(4);
    expect(end.idle).toBe(true);
    expect(end.incoming).toEqual(
      resolving.map((part) => ({ ...part, lettering: undefined })),
    );
  } finally {
    motion.dispose();
  }
});

test("interrupting one playback leaves the next one at its own origin", () => {
  const row = bar();
  const first = shatterMotion(row, row, 813);
  const retained = first.sample(0.5);
  first.dispose();
  const next = shatterMotion(row, row, 813);
  try {
    expect(next.sample(0).time).toBe(0);
    expect(() => first.sample(0.6)).toThrow("playback has ended");
    expect(next.sample(0.5)).toEqual(retained);
  } finally {
    next.dispose();
  }
});
