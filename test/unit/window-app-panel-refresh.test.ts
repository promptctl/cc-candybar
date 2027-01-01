import { panelPhase } from "../../src/window-app/panel-phase";
import { panelRefresh } from "../../src/window-app/panel-refresh";

function panel(beforeFrame?: (draw: () => boolean, discard: () => void) => () => void) {
  const state = {
    now: 0,
    hold: Infinity,
    delay: 0,
    closed: false,
    presence: "covered" as "hidden" | "covered" | "ready",
    posted: 0,
    reads: 0,
    releases: [] as number[],
    displayed: { at: -1, until: Infinity },
    gate: undefined as Promise<void> | undefined,
  };
  const phase = () => panelPhase(state.presence, undefined, 1);
  const refresh = panelRefresh({
    beforeFrame,
    now: () => state.now,
    phase,
    closed: () => state.closed,
    displayed: () => state.displayed,
    async sample(_previous, at) {
      state.reads++;
      const until = state.now + state.hold;
      if (state.gate) await state.gate;
      state.now += state.delay;
      return {
        at,
        until,
        view: {
          release() {
            state.releases.push(at);
          },
        },
      };
    },
    display(next) {
      state.displayed = next;
    },
    post() {
      state.posted++;
    },
  });
  const reveal = () =>
    refresh.ready(() => {
      state.presence = "ready";
      refresh.settle();
    });
  return { state, refresh, reveal, phase };
}

test("a live update keeps its old targets until the frame that presents its replacement", async () => {
  const waiting = Promise.withResolvers<() => void>();
  const { state, refresh, reveal } = panel(draw => {
    waiting.resolve(draw);
    return () => {};
  });
  await reveal();
  const previous = state.displayed;
  refresh.owe();
  const pending = refresh.current();
  const draw = await waiting.promise;
  expect(state.displayed).toBe(previous);
  draw();
  expect(state.displayed.at).toBe(previous.at + 1);
  await pending;
});

test("an invalidated queued view lets the display turn fit the retained view", async () => {
  const first = Promise.withResolvers<() => boolean>();
  const second = Promise.withResolvers<() => boolean>();
  const waiting = [first, second];
  const { state, refresh, reveal } = panel(draw => {
    waiting.shift()!.resolve(draw);
    return () => {};
  });
  await reveal();
  refresh.owe();
  const pending = refresh.current();
  const stale = await first.promise;

  refresh.owe();
  expect(stale()).toBe(false);
  expect(state.displayed.at).toBe(0);
  expect(state.releases).toEqual([1]);

  const current = await second.promise;
  expect(current()).toBe(true);
  await pending;
  expect(state.displayed.at).toBe(2);
});

test("replacing a fit can discard its queued view while the panel remains live", async () => {
  const discard = Promise.withResolvers<() => void>();
  const draw = Promise.withResolvers<() => boolean>();
  let first = true;
  const { state, refresh, reveal } = panel((paint, release) => {
    if (first) discard.resolve(release);
    else draw.resolve(paint);
    first = false;
    return () => {};
  });
  await reveal();
  refresh.owe();
  const pending = refresh.current();
  const release = await discard.promise;
  release();

  const paint = await draw.promise;
  expect(state.releases).toEqual([1]);
  expect(state.displayed.at).toBe(0);
  expect(paint()).toBe(true);
  await pending;
  expect(state.displayed.at).toBe(1);
});

test("hiding a panel retires its waiting view without requiring another drawing frame", async () => {
  const waiting = Promise.withResolvers<void>();
  let cancelled = false;
  const { state, refresh, reveal } = panel(() => {
    waiting.resolve();
    return () => { cancelled = true; };
  });
  await reveal();
  refresh.owe();
  const pending = refresh.current();
  await waiting.promise;
  state.presence = "hidden";
  refresh.settle();
  await pending;
  expect(cancelled).toBe(true);
  expect(state.releases).toEqual([1]);
  expect(state.displayed.at).toBe(0);
});

test("a burst triggers one read while returning and the ready panel keeps its current picture", async () => {
  const { state, refresh, reveal } = panel();
  await refresh.current();
  refresh.owe();
  refresh.owe();
  expect(state.posted).toBe(1);
  await refresh.current();
  expect(state.reads).toBe(2);
  expect(state.displayed.at).toBe(2);
  await reveal();
  expect(state.reads).toBe(2);
});

test("hidden changes take no work until return", async () => {
  const { state, refresh, reveal } = panel();
  await refresh.current();
  state.presence = "hidden";
  refresh.owe();
  refresh.owe();
  await refresh.current();
  expect([state.posted, state.reads]).toEqual([0, 1]);
  state.presence = "covered";
  await reveal();
  expect(state.displayed.at).toBe(2);
});

test.each([
  { hold: 40, delay: 0, away: 80 },
  { hold: 1, delay: 2, away: 0 },
])(
  "a hold of $hold ms that expired during return renews once before the live clock takes over",
  async ({ hold, delay, away }) => {
    const { state, refresh, reveal, phase } = panel();
    state.hold = hold;
    state.delay = delay;
    await refresh.current();
    state.now += away;
    await reveal();
    expect(phase().kind).toBe("live");
    expect(state.reads).toBe(2);
  },
);

test("a change during a pending reveal retires the stale view before input is enabled", async () => {
  const { state, refresh, reveal } = panel();
  const gate = Promise.withResolvers<void>();
  state.gate = gate.promise;
  const showing = reveal();
  refresh.owe();
  expect(state.presence).toBe("covered");
  gate.resolve();
  await showing;
  expect(state.releases).toEqual([0]);
  expect(state.displayed.at).toBe(1);
  expect(state.presence).toBe("ready");
});

test("a late answer for a closed document is released without a redraw", async () => {
  const { state, refresh } = panel();
  const gate = Promise.withResolvers<void>();
  state.gate = gate.promise;
  const read = refresh.current();
  state.closed = true;
  gate.resolve();
  await read;
  expect(state.releases).toEqual([0]);
  expect(state.displayed.at).toBe(-1);
  expect(state.reads).toBe(1);
});

test("a live refresh keeps the last drawing until its replacement arrives", async () => {
  const { state, refresh, reveal } = panel();
  await reveal();
  const previous = state.displayed;
  const gate = Promise.withResolvers<void>();
  state.gate = gate.promise;
  refresh.owe();
  const pending = refresh.current();
  expect(state.displayed).toBe(previous);
  expect(state.releases).toEqual([]);
  gate.resolve();
  await pending;
  expect(state.displayed.at).toBe(previous.at + 1);
});
