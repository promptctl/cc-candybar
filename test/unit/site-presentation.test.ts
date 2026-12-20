import type { DocumentVisibility } from "../../src/window-app/animation-scheduler";
import { presentWindow, type InkedBar, type PresentationPage } from "../../site/ui/presentation";
import type { Display } from "../../site/guide-api";

// [LAW:behavior-not-structure] The guide's bar between full renders, on a
// clock the test owns: what the visitor sees in each span, how often the
// renderer is sampled, and when the page asks for a full render.

interface Run { text: string; fg: string; bg?: string; clickable?: boolean }

function page() {
  let now = 0;
  let ids = 0;
  const frames = new Map<number, () => void>();
  const timers = new Map<number, { at: number; tick: () => void }>();
  const listeners = new Set<() => void>();
  const document = {
    visibilityState: "visible" as DocumentVisibility,
    addEventListener: (_: string, listener: unknown) => listeners.add(listener as () => void),
    removeEventListener: (_: string, listener: unknown) => listeners.delete(listener as () => void),
  };
  const win: PresentationPage = {
    document,
    requestAnimationFrame: (tick) => (frames.set(++ids, tick), ids),
    cancelAnimationFrame: (id) => frames.delete(id),
    setTimeout: (tick, delayMs) => (timers.set(++ids, { at: now + delayMs, tick }), ids),
    clearTimeout: (id) => timers.delete(id),
  };
  return {
    win,
    now: () => now,
    // One display refresh: the clock moves, due timers fire, then every
    // frame callback requested before this refresh runs.
    refresh(ms = 16) {
      now += ms;
      for (const [id, timer] of [...timers]) if (timer.at <= now) { timers.delete(id); timer.tick(); }
      const due = [...frames.values()];
      frames.clear();
      due.forEach(tick => tick());
    },
    show(visibility: DocumentVisibility) {
      document.visibilityState = visibility;
      listeners.forEach(listener => listener());
    },
    waiting: () => frames.size + timers.size,
  };
}

function bar(count: number) {
  const spans = Array.from({ length: count }, () => {
    const style = new Map<string, string>();
    return { textContent: "", style: { setProperty: (key: string, value: string) => style.set(key, value) }, ink: () => style.get("--fg") };
  });
  const classes = new Set<string>();
  const element: InkedBar = {
    spans,
    classList: { add: (name) => classes.add(name), remove: (name) => classes.delete(name) },
  };
  return { element, spans, sampled: () => classes.has("sampled") };
}

// A renderer view whose effect moves until `until`, then expires as the
// drawn frame's sampler does: no sample past the end of its motion.
function display(fitted: Run[], at: () => number, motion: { until: number; text?: (ms: number, i: number) => string }) {
  const samples: number[] = [];
  const view = {
    painted: undefined,
    nextChangeMs: () => (motion.until > at() ? 0 : Infinity),
    sample() {
      const ms = at();
      samples.push(ms);
      if (ms >= motion.until) return undefined;
      return {
        rows: [{ runs: fitted.map((run, i) => ({ ...run, text: motion.text?.(ms, i) ?? run.text, fg: `hsl(${ms % 360} 80% 60%)` })) }],
        nextChangeMs: 0,
      };
    },
  };
  const shown = {
    window: view,
    current: () => true,
    lines: [fitted.map(run => ({ runs: [run] }))],
  } as unknown as Display;
  return { shown, samples };
}

function player() {
  const calls = { refresh: 0, failed: 0 };
  return { calls, player: { refresh: () => void calls.refresh++, failed: () => void calls.failed++ } };
}

const runs: Run[] = [
  { text: " ✦ Opus ", fg: "#fff", bg: "#335" },
  { text: "", fg: "#335" },
  { text: " 🍫 ", fg: "#fff", bg: "#533", clickable: true },
];

test("a retained effect repaints each display frame from samples alone", () => {
  const clock = page();
  const target = bar(runs.length);
  const moving = display(runs, clock.now, { until: Infinity });
  const { calls, player: p } = player();
  presentWindow(clock.win, target.element, moving.shown, p);
  const inks: (string | undefined)[] = [];
  for (let i = 0; i < 5; i++) {
    clock.refresh();
    inks.push(target.spans[0]!.ink());
  }
  expect(moving.samples).toEqual([16, 32, 48, 64, 80]);
  expect(new Set(inks).size).toBe(5);
  expect(target.spans.map(span => span.textContent)).toEqual(runs.map(run => run.text));
  expect(target.sampled()).toBe(true);
  // Motion alone asks for no full render, so the daemon reads nothing.
  expect(calls).toEqual({ refresh: 0, failed: 0 });
});

test("an expired effect asks once for its settled frame, which schedules nothing", () => {
  const clock = page();
  const target = bar(runs.length);
  const moving = display(runs, clock.now, { until: 40 });
  const { calls, player: p } = player();
  presentWindow(clock.win, target.element, moving.shown, p);
  for (let i = 0; i < 5; i++) clock.refresh();
  expect(moving.samples).toEqual([16, 32, 48]);
  expect(calls.refresh).toBe(1);
  expect(clock.waiting()).toBe(0);

  const settled = display(runs, clock.now, { until: 0 });
  presentWindow(clock.win, bar(runs.length).element, settled.shown, p);
  for (let i = 0; i < 5; i++) clock.refresh();
  expect(settled.samples).toEqual([]);
  expect(clock.waiting()).toBe(0);
});

test("a fresh input replaces the moving view at once and motion carries on from the new one", () => {
  const clock = page();
  const target = bar(runs.length);
  const before = display(runs, clock.now, { until: Infinity });
  const { calls, player: p } = player();
  const close = presentWindow(clock.win, target.element, before.shown, p)!;
  clock.refresh();
  clock.refresh();

  const fresh = runs.map((run, i) => (i ? run : { ...run, text: " ✦ Qwen " }));
  const after = display(fresh, clock.now, { until: Infinity });
  close();
  presentWindow(clock.win, target.element, after.shown, p);
  expect(target.spans[0]!.textContent).toBe(" ✦ Qwen ");
  clock.refresh();
  clock.refresh();
  expect(before.samples).toEqual([16, 32]);
  expect(after.samples).toEqual([48, 64]);
  expect(calls.refresh).toBe(0);
});

test("a glyph that keeps its width paints in place; one that changes width needs a fitted render", () => {
  const clock = page();
  const spinner = ["⠋", "⠙", "⠹"];
  const glyph = display(runs, clock.now, { until: Infinity, text: (ms, i) => (i ? runs[i]!.text : ` ${spinner[(ms / 16) % 3]} Opus `) });
  const target = bar(runs.length);
  const { calls, player: p } = player();
  const close = presentWindow(clock.win, target.element, glyph.shown, p)!;
  clock.refresh();
  clock.refresh();
  expect(target.spans[0]!.textContent).toBe(" ⠹ Opus ");
  expect(calls.refresh).toBe(0);
  close();

  const wider = display(runs, clock.now, { until: Infinity, text: (_, i) => (i ? runs[i]!.text : " ✦ Opus 4 ") });
  presentWindow(clock.win, bar(runs.length).element, wider.shown, p);
  clock.refresh();
  expect(calls.refresh).toBe(1);
  expect(clock.waiting()).toBe(0);
});

test("a hidden bar does no animation work and returns at the current moment without replaying missed frames", () => {
  const clock = page();
  const target = bar(runs.length);
  const moving = display(runs, clock.now, { until: Infinity });
  const { calls, player: p } = player();
  const close = presentWindow(clock.win, target.element, moving.shown, p)!;
  clock.refresh();
  clock.show("hidden");
  expect(clock.waiting()).toBe(0);
  for (let i = 0; i < 600; i++) clock.refresh();
  expect(moving.samples).toEqual([16]);
  expect(calls.refresh).toBe(0);

  clock.show("visible");
  expect(calls.refresh).toBe(1);
  // The full render that answers the return draws at the current time.
  const returned = display(runs, clock.now, { until: Infinity });
  close();
  presentWindow(clock.win, target.element, returned.shown, p);
  clock.refresh();
  expect(returned.samples).toEqual([clock.now()]);
  expect(moving.samples).toEqual([16]);
});

test("a render that lands after the tab is hidden waits for the visitor to return", () => {
  const clock = page();
  clock.show("hidden");
  const late = display(runs, clock.now, { until: Infinity });
  const { calls, player: p } = player();
  presentWindow(clock.win, bar(runs.length).element, late.shown, p);
  for (let i = 0; i < 60; i++) clock.refresh();
  expect(clock.waiting()).toBe(0);
  expect(late.samples).toEqual([]);
  clock.show("visible");
  expect(calls.refresh).toBe(1);
});
