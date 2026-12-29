import { Presses, type PointerStream } from "../../site/ui/presses";

// [LAW:behavior-not-structure] Which control an activation's pointer went
// down on, as the pointer stream says, while other pointers go down, lift
// or cancel around it. The browser tier proves the same rule on the bar.

// Two of the bar's controls, and the terminal around them.
const [stop, mark, terminal] = [new EventTarget(), new EventTarget(), new EventTarget()];

function page() {
  // The document's capture listeners, each until its watch is aborted.
  const listeners: Parameters<PointerStream["addEventListener"]>[] = [];
  const stream: PointerStream = { addEventListener: (...listener) => void listeners.push(listener) };
  const presses = new Presses();
  // A pointer event as the document captures it: the path from the
  // target it was dispatched to, outward.
  const send = (type: string, pointerId: number, path: readonly EventTarget[] = [], isPrimary = true) => {
    for (const [on, listener, { signal }] of listeners)
      if (on === type && !signal.aborted) listener({ pointerId, isPrimary, composedPath: () => path });
  };
  return {
    presses,
    watch: () => presses.watch(stream),
    down: (pointerId: number, on: EventTarget, isPrimary = true) => send("pointerdown", pointerId, [on], isPrimary),
    up: (pointerId: number, isPrimary = true) => send("pointerup", pointerId, [], isPrimary),
    cancel: (pointerId: number) => send("pointercancel", pointerId),
  };
}
const MOUSE = 1;

test("an activation answers the control its pointer went down on", () => {
  const { presses, watch, down, up } = page();
  watch();
  down(MOUSE, stop);
  expect(presses.holding(stop)).toBe(true);
  up(MOUSE);
  expect(presses.holding(stop)).toBe(false);
  expect(presses.began(stop)).toBe(true);
  expect(presses.began(mark)).toBe(false);
});

test("leaving ends the pressed style and preserves the click's origin", () => {
  const { presses, watch, down, up } = page();
  watch();
  down(MOUSE, stop);
  presses.leave(MOUSE);
  expect(presses.holding(stop)).toBe(false);
  up(MOUSE);
  expect(presses.began(stop)).toBe(true);
});

test("a press begun on no control retires an older press", () => {
  const { presses, watch, down, up } = page();
  watch();
  down(MOUSE, stop);
  up(MOUSE);
  down(41, terminal);
  up(41);
  expect(presses.began(stop)).toBe(false);
});

test("another pointer's cancel or a second finger leaves the mouse's press", () => {
  const { presses, watch, down, cancel } = page();
  watch();
  down(41, terminal);
  // A right press whose menu opens before it lifts.
  down(MOUSE, stop);
  cancel(41);
  down(42, mark, false);
  expect(presses.began(stop)).toBe(true);
});

test("a cancelled pointer, or one down before the watch, makes no activation", () => {
  const cancelled = page();
  cancelled.watch();
  cancelled.down(41, stop);
  cancelled.cancel(41);
  expect(cancelled.presses.began(stop)).toBe(false);

  const early = page();
  early.down(MOUSE, stop);
  early.watch();
  early.up(MOUSE);
  expect(early.presses.began(stop)).toBe(false);
});

test("the player's watch is one at a time, ends once, and is required", () => {
  const { presses, watch, down, up } = page();
  expect(() => presses.began(stop)).toThrow("not listening");
  const end = watch();
  expect(() => watch()).toThrow("already watched");
  end();
  end();
  down(MOUSE, stop);
  expect(() => presses.began(stop)).toThrow("not listening");
  watch();
  up(MOUSE);
  expect(presses.began(stop)).toBe(false);
});
