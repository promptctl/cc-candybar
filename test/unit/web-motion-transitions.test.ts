import { motionOf, revealSignal, traceStartedAt } from "../../src/bar-window/motion";
import { withMotion } from "../../src/render/web-motion";

const before = { name: "tests", value: "0" };
const after = { key: "tests", signal: { name: "tests", value: "1" } };

test("a changed reading reveals only when transitions are enabled", () => {
  expect(revealSignal(before, { ...after, transitions: false })).toBe(false);
  expect(revealSignal(before, { ...after, transitions: true })).toBe(true);
  expect(revealSignal(before, { ...after, signal: before, transitions: true })).toBe(false);
  expect(revealSignal(undefined, { ...after, transitions: true })).toBe(false);
  expect(revealSignal({ name: "other", value: "0" }, { ...after, transitions: true })).toBe(false);
});

test("enabling transitions does not replay a call observed while they were off", () => {
  const trace = { id: "call-1", target: "tests", result: "pass" } as const;
  const reading = { key: "tool", trace };
  const returned = new Map<string, string>();
  let sent = -Infinity;
  function observe(transitions: boolean, now: number, id: string) {
    const current = { ...reading, transitions, trace: { ...trace, id } };
    sent = traceStartedAt(current, returned.get(current.key), sent, now, true);
    returned.set(current.key, current.trace.id);
    return sent;
  }
  expect(observe(false, 100, "call-1")).toBe(-Infinity);
  expect(observe(true, 200, "call-1")).toBe(-Infinity);
  expect(observe(true, 300, "call-2")).toBe(300);
  expect(observe(false, 400, "call-2")).toBe(-Infinity);
  expect(observe(true, 500, "call-2")).toBe(-Infinity);
});

test("the fitted web reading carries the frame's transition setting", () => {
  const owner = {};
  const items = [{ owner, placement: { motion: after } }] as unknown as Parameters<
    typeof withMotion
  >[0];
  const clock = {} as Parameters<typeof withMotion>[1];
  const segment = { style: { anchor: { owner } } } as unknown as Parameters<
    ReturnType<typeof withMotion>
  >[0];
  for (const transitions of [false, true]) {
    const convert = withMotion(items, clock, () => ({ text: "Tests" }), transitions);
    const reading = motionOf(convert(segment, null));
    expect(reading?.transitions).toBe(transitions);
    expect(reading && revealSignal(before, reading)).toBe(transitions);
  }
});
