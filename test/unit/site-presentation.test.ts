import type { AnimationClock } from "../../src/window-app/animation-scheduler";
import type { PanelRun } from "../../src/render/picture";
import { animateWindow, paintWindow, type InkedBar } from "../../site/ui/presentation";

// [LAW:behavior-not-structure] The guide's bar between full renders, on a
// clock the test owns: what the visitor sees in each span, how often the
// renderer is sampled, and when the page asks for a full render.

function page() {
  let now = 0;
  let ids = 0;
  const frames = new Map<number, () => void>();
  const timers = new Map<number, { at: number; tick: () => void }>();
  const win: AnimationClock = {
    document: { visibilityState: "visible" },
    performance: { now: () => now },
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
    waiting: () => frames.size + timers.size,
  };
}

// The bar React renders, as each commit hands it over: the spans it holds
// then, which a later commit can replace.
function bar(fitted: readonly PanelRun[]) {
  const span = (text: string) => {
    const style = new Map<string, string>();
    return { textContent: text, style: { setProperty: (key: string, value: string) => style.set(key, value) }, ink: () => style.get("--fg") };
  };
  const classes = new Set<string>();
  const classList: InkedBar["classList"] = { toggle: (name, force) => (force ? classes.add(name) : classes.delete(name), !!force) };
  const commit = () => ({ spans: fitted.map(run => span(run.text)), classList });
  let current = commit();
  return {
    get element(): InkedBar { return current; },
    spans: () => current.spans,
    sampled: () => classes.has("sampled"),
    // React re-keys every span, as for a button whose availability changed.
    replace: () => void (current = commit()),
  };
}

// A renderer view whose effect moves until `until`, then expires as the
// drawn frame's sampler does: no sample past the end of its motion. A
// committed sample becomes what the view has painted. Its lifetime ends
// as the guide ends it, for a hidden tab or a newer draw.
function display(
  fitted: readonly PanelRun[],
  at: () => number,
  motion: { until: number; text?: (ms: number, i: number) => string; commit?: () => void },
) {
  const samples: number[] = [];
  let live = true;
  let painted: readonly { runs: readonly PanelRun[] }[] | undefined;
  const shown: Parameters<typeof animateWindow>[2] = {
    window: {
      get painted() { return painted; },
      nextChangeMs: () => (motion.until > at() ? 0 : Infinity),
      sample() {
        const ms = at();
        samples.push(ms);
        if (ms >= motion.until) return undefined;
        const rows = [{ runs: fitted.map((run, i) => ({ ...run, text: motion.text?.(ms, i) ?? run.text, fg: `hsl(${ms % 360} 80% 60%)` })) }];
        return { rows, nextChangeMs: 0, commit: () => { motion.commit?.(); painted = rows; } };
      },
    },
    current: () => live,
    lines: [fitted.map(run => ({ runs: [run] }))],
  };
  return { shown, samples, end: () => void (live = false) };
}

function player() {
  const calls = { refresh: 0, failed: 0 };
  return { calls, player: { refresh: () => void calls.refresh++, failed: () => void calls.failed++ } };
}

// A React commit of the bar for this display: the commit's paint, then the
// display's clock, which the bar keys on the display alone.
function mount(clock: ReturnType<typeof page>, target: ReturnType<typeof bar>, shown: ReturnType<typeof display>["shown"], p: ReturnType<typeof player>["player"]) {
  paintWindow(target.element, shown, p);
  return animateWindow(clock.win, () => target.element, shown, p);
}

const runs: PanelRun[] = [
  { text: " ✦ Opus ", fg: "#fff", bg: "#335", clickable: false, attrs: [] },
  { text: "", fg: "#335", clickable: false, attrs: [] },
  { text: " 🍫 ", fg: "#fff", bg: "#533", clickable: true, attrs: [] },
];

test("a retained effect repaints each display frame from samples alone", () => {
  const clock = page();
  const target = bar(runs);
  const moving = display(runs, clock.now, { until: Infinity });
  const { calls, player: p } = player();
  mount(clock, target, moving.shown, p);
  const inks: (string | undefined)[] = [];
  for (let i = 0; i < 5; i++) {
    clock.refresh();
    inks.push(target.spans()[0]!.ink());
  }
  expect(moving.samples).toEqual([16, 32, 48, 64, 80]);
  expect(new Set(inks).size).toBe(5);
  expect(target.spans().map(span => span.textContent)).toEqual(runs.map(run => run.text));
  expect(target.sampled()).toBe(true);
  // Motion alone asks for no full render, so the daemon reads nothing.
  expect(calls).toEqual({ refresh: 0, failed: 0 });
});

test("spans React replaces mid-motion take the committed sample at once and every frame after", () => {
  const clock = page();
  const target = bar(runs);
  const moving = display(runs, clock.now, { until: Infinity });
  const { calls, player: p } = player();
  mount(clock, target, moving.shown, p);
  clock.refresh();
  clock.refresh();
  const [old] = target.spans();
  target.replace();
  paintWindow(target.element, moving.shown, p);
  expect(target.spans()[0]!.ink()).toBe(old!.ink());
  clock.refresh();
  expect(target.spans()[0]!.ink()).toBe("hsl(48 80% 60%)");
  expect(old!.ink()).toBe("hsl(32 80% 60%)");
  expect(calls).toEqual({ refresh: 0, failed: 0 });
});

test("a bar with no committed sample shows its fitted runs and is not marked sampled", () => {
  const clock = page();
  const target = bar(runs);
  // React kept a span whose last sampled glyph differs from its fitted text.
  target.spans()[0]!.textContent = " ⠙ Opus ";
  const still = display(runs, clock.now, { until: 0 });
  const { calls, player: p } = player();
  mount(clock, target, still.shown, p);
  expect(target.spans().map(span => span.textContent)).toEqual(runs.map(run => run.text));
  expect(target.sampled()).toBe(false);
  expect(clock.waiting()).toBe(0);
  expect(calls).toEqual({ refresh: 0, failed: 0 });
});

test("a windowless display after a sampled one shows its fitted runs and drops the sampled colours", () => {
  const clock = page();
  const target = bar(runs);
  const spinner = display(runs, clock.now, { until: Infinity, text: (ms, i) => (i ? runs[i]!.text : " ⠙ Opus ") });
  const { calls, player: p } = player();
  const close = mount(clock, target, spinner.shown, p);
  clock.refresh();
  expect(target.sampled()).toBe(true);
  expect(target.spans()[0]!.textContent).toBe(" ⠙ Opus ");

  // A switch to a terminal renderer: React keeps the bar and its spans.
  close();
  const terminal: Parameters<typeof animateWindow>[2] = { window: undefined, current: () => true, lines: [runs.map(run => ({ runs: [run] }))] };
  mount(clock, target, terminal, p);
  expect(target.sampled()).toBe(false);
  expect(target.spans().map(span => span.textContent)).toEqual(runs.map(run => run.text));
  clock.refresh();
  expect(clock.waiting()).toBe(0);
  expect(calls).toEqual({ refresh: 0, failed: 0 });
});

test("spans a commit replaces after the display ended still show its last sample", () => {
  const clock = page();
  const target = bar(runs);
  const moving = display(runs, clock.now, { until: Infinity });
  const { calls, player: p } = player();
  mount(clock, target, moving.shown, p);
  clock.refresh();
  moving.end();
  target.replace();
  paintWindow(target.element, moving.shown, p);
  expect(target.spans()[0]!.ink()).toBe("hsl(16 80% 60%)");
  expect(target.sampled()).toBe(true);
  expect(calls).toEqual({ refresh: 0, failed: 0 });
});

test("an expired effect asks once for its settled frame, which schedules nothing", () => {
  const clock = page();
  const target = bar(runs);
  const moving = display(runs, clock.now, { until: 40 });
  const { calls, player: p } = player();
  mount(clock, target, moving.shown, p);
  for (let i = 0; i < 5; i++) clock.refresh();
  expect(moving.samples).toEqual([16, 32, 48]);
  expect(calls.refresh).toBe(1);
  expect(clock.waiting()).toBe(0);

  const settled = display(runs, clock.now, { until: 0 });
  mount(clock, bar(runs), settled.shown, p);
  for (let i = 0; i < 5; i++) clock.refresh();
  expect(settled.samples).toEqual([]);
  expect(clock.waiting()).toBe(0);
});

test("a fresh input replaces the moving view at once and motion carries on from the new one", () => {
  const clock = page();
  const target = bar(runs);
  const before = display(runs, clock.now, { until: Infinity });
  const { calls, player: p } = player();
  const close = mount(clock, target, before.shown, p);
  clock.refresh();
  clock.refresh();

  const fresh = runs.map((run, i) => (i ? run : { ...run, text: " ✦ Qwen " }));
  const after = display(fresh, clock.now, { until: Infinity });
  close();
  mount(clock, target, after.shown, p);
  expect(target.spans()[0]!.textContent).toBe(" ✦ Qwen ");
  expect(target.sampled()).toBe(false);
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
  const target = bar(runs);
  const { calls, player: p } = player();
  const close = mount(clock, target, glyph.shown, p);
  clock.refresh();
  clock.refresh();
  expect(target.spans()[0]!.textContent).toBe(" ⠹ Opus ");
  expect(calls.refresh).toBe(0);
  close();

  const wider = display(runs, clock.now, { until: Infinity, text: (_, i) => (i ? runs[i]!.text : " ✦ Opus 4 ") });
  mount(clock, bar(runs), wider.shown, p);
  clock.refresh();
  expect(calls.refresh).toBe(1);
  expect(clock.waiting()).toBe(0);
});

// The guide ends a display's lifetime when its tab hides, and the player
// draws a new one on return (both pinned in the integration tests).
test("a display whose lifetime ends stops moving, and its successor starts at the current moment", () => {
  const clock = page();
  const target = bar(runs);
  const moving = display(runs, clock.now, { until: Infinity });
  const { calls, player: p } = player();
  const close = mount(clock, target, moving.shown, p);
  clock.refresh();
  moving.end();
  for (let i = 0; i < 600; i++) clock.refresh();
  expect(moving.samples).toEqual([16]);
  expect(clock.waiting()).toBe(0);
  expect(calls).toEqual({ refresh: 0, failed: 0 });

  const returned = display(runs, clock.now, { until: Infinity });
  close();
  mount(clock, target, returned.shown, p);
  clock.refresh();
  expect(returned.samples).toEqual([clock.now()]);
  expect(moving.samples).toEqual([16]);
});

test("a display whose lifetime ended before it mounted does no animation work", () => {
  const clock = page();
  const late = display(runs, clock.now, { until: Infinity });
  late.end();
  const { calls, player: p } = player();
  mount(clock, bar(runs), late.shown, p);
  for (let i = 0; i < 60; i++) clock.refresh();
  expect(clock.waiting()).toBe(0);
  expect(late.samples).toEqual([]);
  expect(calls).toEqual({ refresh: 0, failed: 0 });
});

test("a frame that fails after sampling reaches the bar's warning and stops", () => {
  const clock = page();
  const broken = display(runs, clock.now, { until: Infinity, commit: () => { throw Error("commit failed"); } });
  const { calls, player: p } = player();
  mount(clock, bar(runs), broken.shown, p);
  clock.refresh();
  clock.refresh();
  expect(calls).toEqual({ refresh: 0, failed: 1 });
  expect(clock.waiting()).toBe(0);
});
