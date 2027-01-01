import type { Tracks } from "../../site/ui/studio/tracks";
import { controls, initial, mapped, player, readTake, recordPoint, roll, withRamp } from "../../site/ui/studio/settings";
import { fromLink, withCurve } from "../../site/ui/studio/transfer";
import { rampAt } from "../../site/ui/studio/easing";
import { library } from "../../site/ui/studio/curve-library";

// A fourth instrument can exercise the kit with no renderer or browser globals.
const rig: Tracks = {
  slug: "rig", title: "Rig", seed: 7519, duration: 8,
  motion: { key: "rpm", from: 23, to: -23 },
  panels: [{ name: "Drive", hint: "", controls: [
    { key: "rpm", label: "Rate", kind: "range", unit: "rpm", min: -50, max: 50, step: 1, initial: 23 },
    { key: "x", label: "Position", kind: "range", unit: "cm", min: 0, max: 1000, step: 1, initial: 500, recordDrag: true },
    { key: "gear", label: "Gear", kind: "choice", labels: ["Low", "High"], initial: 0 },
    { key: "ink", label: "Ink", kind: "toggle", initial: 0 },
  ] }],
};

test("a hand-edited curve carries just the timing, including through an existing draft", () => {
  const cubic = { kind: "cubic", x1: 0, x2: 1, y1: 0, y2: 0 } as const;
  const link = new URL(withCurve("spin-paint.html", cubic), "https://example.org/pr-7/");
  expect(link.pathname).toBe("/pr-7/spin-paint.html");
  const received = fromLink(link.hash)!;
  expect(received).toEqual(cubic);
  const draft = { ...mapped(rig, library.Float), seed: 122, actions: [1], locked: ["x"] };
  const turned = mapped(rig, received, recordPoint(draft, "x", 0.5, 320, true));
  expect(turned).toMatchObject({ seed: 122, actions: [1], locked: ["x"] });
  const wheel = player(rig, turned)(rig.duration / 2);
  expect(wheel.get("x")).toBe(320);
  expect(wheel.get("rpm")).toBe(17.25);
  const energy = { ...rig, motion: { key: "rpm", from: 1, to: 17 } };
  expect(player(energy, mapped(energy, received))(4).get("rpm")).toBe(3);
  expect(rampAt(.5, { curve: received, to: 2 }, .5)).toBe(.6875);
  expect(fromLink("#relay")).toBeUndefined();
  expect(() => fromLink("#curve={}")).toThrow();
});

test("locking a parameter keeps its curve and rolling a subset preserves independent draws", () => {
  const take = { ...mapped(rig, library.Float), locked: ["rpm"] };
  const group = controls(rig);
  const next = roll(take, group);
  expect(next).toEqual(roll(take, [...group].reverse()));
  expect(next.ramps).toEqual(take.ramps);
  expect(next.values.rpm).toBe(take.values.rpm);
  expect(next.values.gear).toBe(roll(take, group.filter(c => c.key === "gear")).values.gear);
  expect(next.values.gear).not.toBe(take.values.gear);
});

test("actions occur once at their marks, independent of seeking", () => {
  const at = player(rig, readTake(rig, { ...initial(rig), actions: [.75, 2] }));
  expect(at(.74).actions).toEqual([]);
  expect(at(.75).actions).toEqual([.75]);
  expect(at(2).actions).toEqual([.75, 2]);
  expect(at(.75).actions).toEqual([.75]);
});

test("a second stroke preserves the earlier path and the unrelated ramp", () => {
  let take = mapped(rig, library.Spring);
  take = recordPoint(take, "x", 1, 300, true);
  take = recordPoint(take, "x", 2, 500, false);
  expect(player(rig, take)(1.5).get("x")).toBe(400);
  const restored = readTake(rig, recordPoint(take, "x", 1.6, 350, true));
  expect(player(rig, restored)(1).get("x")).toBe(300);
  expect(player(rig, restored)(2).get("x")).toBe(350);
  expect(restored.ramps.rpm).toMatchObject({ curve: library.Spring });
  expect(player(rig, withRamp(restored, "x", 500))(1).get("x")).toBe(500);
});

test("foreign takes, incomplete controls and invalid timelines refuse before replacement", () => {
  const take = initial(rig);
  for (const bad of [
    { ...take, instrument: "foreign" }, { ...take, values: {} }, { ...take, actions: [9] },
    { ...take, ramps: { ink: { to: 2, curve: library.Linear } } },
    { ...take, ramps: { rpm: { to: 90, curve: library.Float } } },
    { ...take, ramps: { x: { points: [{ time: 2, value: 450 }, { time: 1, value: 500 }] } } },
  ]) expect(() => readTake(rig, bad)).toThrow();
  expect(take).toEqual(initial(rig));
});
