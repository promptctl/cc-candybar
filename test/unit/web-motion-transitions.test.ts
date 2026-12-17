import { light, recoil } from "../../src/render/response";
import { observeSignal, observeTrace, revealSignal } from "../../src/bar-window/motion";

const before = { name: "tests", value: "0" };
const after = { key: "tests", signal: { name: "tests", value: "1" } };

test("a changed reading reveals only when transitions are enabled", () => {
  expect(revealSignal(before, { ...after, transitions: false })).toBe(false);
  expect(revealSignal(before, { ...after, transitions: true })).toBe(true);
  expect(revealSignal(before, { ...after, signal: before, transitions: true })).toBe(false);
  expect(revealSignal(undefined, { ...after, transitions: true })).toBe(false);
  expect(revealSignal({ name: "other", value: "0" }, { ...after, transitions: true })).toBe(false);
});

test.each([recoil, light])("a named recovery consumes one change across repeated polls %#", (response) => {
  const rules = [{ name: "deploy", from: "red", to: "green", response }];
  const paint = (value: string, name = "deploy") =>
    ({ transitions: true, key: "status", signal: { name, value } });
  const red = paint("red"), green = paint("green");
  expect(observeSignal(undefined, red, 100, rules)).toBeUndefined();
  const hit = observeSignal({ reading: red }, green, 200, rules);
  expect(hit).toEqual({ at: 200, kind: "hit", response });
  expect(observeSignal({ reading: green, change: hit }, green, 400, rules)).toBe(hit);
  expect(observeSignal({ reading: red }, { ...green, transitions: false }, 200, rules)).toBeUndefined();
  expect(observeSignal({ reading: green }, red, 300, rules)?.kind).toBe("wash");
  expect(observeSignal({ reading: paint("red", "tests") }, paint("green","tests"), 200, rules)?.kind).toBe("wash");
  expect(observeSignal({ reading: green, change: hit }, paint("green","other"), 500, rules)).toBeUndefined();
});

test("enabling transitions does not replay a call observed while they were off", () => {
  const trace = { id: "call-1", target: "tests", result: "pass" } as const;
  const reading = { key: "tool", trace };
  const returned = new Map<string, string>();
  let sent = -Infinity;
  function observe(transitions: boolean, now: number, id: string) {
    const current = { ...reading, transitions, trace: { ...trace, id } };
    sent = observeTrace(current, returned, sent, now, true);
    return sent;
  }
  expect(observe(false, 100, "call-1")).toBe(-Infinity);
  expect(observe(true, 200, "call-1")).toBe(-Infinity);
  expect(observe(true, 300, "call-2")).toBe(300);
  expect(observe(false, 400, "call-2")).toBe(-Infinity);
  expect(observe(true, 500, "call-2")).toBe(-Infinity);
});
