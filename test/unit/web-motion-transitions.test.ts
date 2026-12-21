import { COMPONENTS, responseOf, recoil } from "../../src/render/response";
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

test.each(["production", "staging"])("a named %s recovery consumes one change across repeated polls", (name) => {
  const paint = (value: string, identity = name) =>
    ({ transitions: true, key: "status", signal: { name: identity, value,
      on: { from:"red", to:"green", effects: COMPONENTS } } });
  const red = paint("red"), green = paint("green");
  expect(observeSignal(undefined, green, 100)).toBeUndefined();
  const hit = observeSignal({ reading: red }, green, 200);
  if (hit?.kind !== "hit") throw Error("Expected a recovery");
  expect(hit.at).toBe(200);
  for(const direct of [true, false])
    expect(hit.response(50, 1, direct)).toEqual(recoil(50, 1, direct));
  expect(observeSignal({ reading: green, change: hit }, green, 400)).toBe(hit);
  expect(observeSignal({ reading: green }, green, 2000)).toBeUndefined();
  expect(observeSignal({ reading: red }, { ...green, transitions: false }, 200)).toBeUndefined();
  // Transitions turned off end a change still in flight, whatever it reads.
  expect(observeSignal({ reading: green, change: hit }, { ...green, transitions: false }, 300)).toBeUndefined();
  expect(observeSignal({ reading: green }, red, 300)?.kind).toBe("wash");
  // Newer evidence takes over a change still in flight, from its own moment.
  expect(observeSignal({ reading: green, change: hit }, red, 300)).toMatchObject({ kind: "wash", at: 300 });
  expect(observeSignal({ reading: paint("red", "tests") }, green, 200)).toBeUndefined();
  const again = observeSignal({ reading: red }, green, 2500);
  expect(again).toMatchObject({kind:"hit",at:2500});
});

test("the same landing can illuminate the reading, its neighbours or move the ink independently", () => {
  const flash = responseOf(["flash"]);
  const reflected = responseOf(["reflection"]);
  const bounce = responseOf(["recoil"]);
  expect(flash.response(0, 0, true)).toEqual({shift:0, light:1});
  expect(flash.response(0, 1, false).light).toBe(0);
  expect(reflected.response(0, 1, false).light).toBeGreaterThan(0);
  expect(reflected.response(0, 0, true).light).toBe(0);
  expect(bounce.response(0,0,true)).toEqual({shift:0,light:0});
  expect(bounce.response(50,0,true)).toEqual({shift:1.7,light:0});
  expect(bounce.duration).toBe(100);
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

test("a call the page opened on starts no pulse, a call that returns later starts one, a second call restarts it at its own return, and the same call drawn again keeps its start", () => {
  const returned = new Map<string, string>();
  const at = (id: string, previous: number, now: number, observed = true) =>
    observeTrace(
      { key: "tool", transitions: true, trace: { id, target: "tests", result: "fail" } },
      returned,
      previous,
      now,
      observed,
    );
  // A page opened on a finished call shows its result, not a pulse for it.
  expect(at("call-1", -Infinity, 100, false)).toBe(-Infinity);
  const first = at("call-2", -Infinity, 200);
  expect(first).toBe(200);
  // The same call drawn again, at another width or after a menu, keeps its start.
  expect(at("call-2", first, 260)).toBe(200);
  // A call that returns while the last one is still in flight starts its own.
  expect(at("call-3", first, 300)).toBe(300);
  // A reading with no call in it has nothing to draw, and does not forget the
  // last call: the same call shown again is not new.
  expect(observeTrace({ key: "tool", transitions: true }, returned, 300, 400, true)).toBe(-Infinity);
  expect(at("call-3", -Infinity, 500)).toBe(-Infinity);
});
