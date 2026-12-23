import { WindowHelpers } from "../../src/daemon/window-helpers";
import { heldClock } from "../helpers/held-clock";

// A helper as the engine sees it: it shows the sessions it is asked for,
// says when its window is clear, and ends.
function helperOf(helpers: WindowHelpers) {
  const asked: string[][] = [];
  const exit = Promise.withResolvers<void>();
  const ended = exit.promise.then(() => ({
    ok: true as const,
    stdout: "",
    stderr: "",
    exitCode: 0,
  }));
  let clear: () => void = () => {};
  helpers.add((cleared) => {
    clear = cleared;
    return {
      panels: (sessions: readonly string[]) => void asked.push([...sessions]),
      ended,
    };
  });
  // The engine heard the end first: it listened before the test did.
  const end = async () => {
    exit.resolve();
    await ended;
  };
  return { asked, clear: () => clear(), end };
}

test("an engine with no helper has no window to clear", () => {
  let cleared = 0;
  const helpers = new WindowHelpers(() => cleared++, heldClock(new Date(0)));
  helpers.panels(["s1"]);
  expect(cleared).toBe(0);
  helpers.panels([]);
  expect(cleared).toBe(1);
});

test("a window is clear once every helper asked to show nothing has said so, the one still closing included", () => {
  let cleared = 0;
  const helpers = new WindowHelpers(() => cleared++, heldClock(new Date(0)));
  // A suspended generation's helper is still closing as the next one starts.
  const closing = helperOf(helpers);
  const next = helperOf(helpers);
  helpers.panels(["s1"]);
  expect(next.asked).toEqual([["s1"]]);
  // A helper's clear that nothing asked for says nothing of the window.
  closing.clear();
  expect(cleared).toBe(0);
  helpers.panels([]);
  expect([closing.asked.at(-1), next.asked.at(-1)]).toEqual([[], []]);
  next.clear();
  expect(cleared).toBe(0);
  closing.clear();
  expect(cleared).toBe(1);
});

test("a helper that fails as it opens says its window is clear, and that clear says nothing of the engine's window", () => {
  let cleared = 0;
  const helpers = new WindowHelpers(() => cleared++, heldClock(new Date(0)));
  const open = helperOf(helpers);
  const failed = helpers.add((clear) => {
    clear();
    return { panels: () => clear(), ended: new Promise<never>(() => {}) };
  });
  expect(failed).toBeDefined();
  expect(cleared).toBe(0);
  helpers.panels([]);
  expect(cleared).toBe(0);
  open.clear();
  expect(cleared).toBe(1);
});

test("a helper that ended is not waited on", async () => {
  let cleared = 0;
  const helpers = new WindowHelpers(() => cleared++, heldClock(new Date(0)));
  const gone = helperOf(helpers);
  await gone.end();
  helpers.panels([]);
  expect(gone.asked).toEqual([]);
  expect(cleared).toBe(1);
});

test("a helper that ends without saying its window is clear holds nothing back", async () => {
  let cleared = 0;
  const helpers = new WindowHelpers(() => cleared++, heldClock(new Date(0)));
  const silent = helperOf(helpers);
  helpers.panels([]);
  expect(cleared).toBe(0);
  await silent.end();
  expect(cleared).toBe(1);
});
