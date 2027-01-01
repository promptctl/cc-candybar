import {
  animatePanel,
  playFrames,
} from "../../src/window-app/animation-scheduler";
import {
  displayClock,
  displayWake,
  nextAnimationSchedule,
  scheduleAnimation,
} from "../../src/render/animation-scheduler";

test("a display supplies target times on demand and a retired request cannot advance the replacement", async () => {
  const requests: string[] = [];
  const pending: ((target: number) => void)[] = [];
  const displayFrame = {
    postMessage(action: string) {
      requests.push(action);
      if (action === "stop") return Promise.resolve(null);
      return new Promise<number>((resolve) => pending.push(resolve));
    },
  };
  const unexpected = (): never => {
    throw Error("Unexpected browser wake");
  };
  const child = {
    document: Object.assign(new EventTarget(), {
      visibilityState: "visible" as const,
    }),
    performance: { now: () => 3000 },
    requestAnimationFrame: unexpected,
    cancelAnimationFrame: unexpected,
    setTimeout: unexpected,
    clearTimeout: unexpected,
  };
  const draws: number[] = [];
  const fail = (error: Error) => {
    throw error;
  };
  const retire = playFrames(child, displayFrame, {
    paint(at) {
      draws.push(at);
      return true;
    },
    complete: unexpected,
    failed: fail,
  });
  expect(requests).toEqual(["next"]);
  retire();
  const stop = playFrames(
    child,
    displayFrame,
    {
      paint(at) {
        expect(pending).toHaveLength(0);
        draws.push(at);
        if (draws.length === 3) stop();
        return true;
      },
      complete: unexpected,
      failed: fail,
    },
  );
  pending.shift()!(900);
  await Promise.resolve();
  expect(draws).toEqual([]);
  // One interval at 120 Hz, then two and three. The host can miss a
  // refresh without producing a queue of stale pictures.
  for (const target of [1000 / 120, 25, 50]) {
    expect(pending).toHaveLength(1);
    pending.shift()!(target);
    await Promise.resolve();
  }
  stop();
  expect(draws).toEqual([1000 / 120, 25, 50]);
  expect(requests).toEqual(["next", "stop", "next", "next", "next", "stop"]);
});

test("a transfer holds at most one display request and cancellation wins a late refusal", async () => {
  const transfer = Promise.withResolvers<boolean>();
  const requestAnimationFrame = jest.fn();
  const child = {
    document: Object.assign(new EventTarget(), {
      visibilityState: "visible" as const,
    }),
    performance: { now: () => 0 },
    requestAnimationFrame,
    cancelAnimationFrame: jest.fn(),
    setTimeout: jest.fn(),
    clearTimeout: jest.fn(),
  };
  const postMessage = jest.fn().mockResolvedValue(8);
  const paint = jest.fn().mockReturnValue(true);
  const stop = playFrames(
    child,
    { postMessage },
    {
      paint,
      complete: jest.fn(),
      failed(e) {
        throw e;
      },
    },
    { submit: () => transfer.promise, drain: jest.fn() },
  );
  await Promise.resolve();
  expect(paint).toHaveBeenCalledWith(8);
  expect(postMessage.mock.calls).toEqual([["next"]]);
  stop();
  transfer.resolve(false);
  await Promise.resolve();
  expect(postMessage.mock.calls).toEqual([["next"], ["stop"]]);
  expect(requestAnimationFrame).not.toHaveBeenCalled();
});

test.each(["first request", "next request", "upload"])(
  "the browser keeps time spent waiting for a failed %s and stops on the last draw",
  async (failure) => {
    let now = 2800;
    const frames: Array<() => void> = [];
    const draws: number[] = [];
    const targets = failure === "first request" ? [null] : [25, null];
    const expected = failure === "first request" ? [717] : [25, 542];
    const child = {
      document: Object.assign(new EventTarget(), {
        visibilityState: "visible" as const,
      }),
      performance: { now: () => now },
      requestAnimationFrame: (fn: () => void) => frames.push(fn),
      cancelAnimationFrame: (id: number) => frames.splice(id - 1, 1),
      setTimeout: () => {
        throw Error("A visible panel should use a frame");
      },
      clearTimeout() {},
    };
    const stop = playFrames(
      child,
      {
        async postMessage() {
          return targets.shift() ?? null;
        },
      },
      {
        paint(at) {
          draws.push(at);
          return draws.length < expected.length;
        },
        complete: jest.fn(),
        failed(error) {
          throw error;
        },
      },
      failure === "upload"
        ? { submit: async () => false, drain: jest.fn() }
        : undefined,
    );
    if (failure !== "first request") {
      now = 3000;
      await Promise.resolve();
      expect(draws).toEqual([25]);
    }
    now = 3500;
    await Promise.resolve();
    now += 17;
    frames.shift()!();
    expect(draws).toEqual(expected);
    expect(frames).toHaveLength(0);
    stop();
  },
);

test.each([false, true])(
  "the final pose is submitted before draining, with cancellation=%s",
  async (interrupted) => {
    const sent = Promise.withResolvers<boolean>();
    const drainStarted = Promise.withResolvers<void>();
    const presented = Promise.withResolvers<void>();
    const unexpected = () => {
      throw Error("Unexpected browser wake");
    };
    const child = {
      document: Object.assign(new EventTarget(), {
        visibilityState: "visible" as const,
      }),
      performance: { now: () => 0 },
      requestAnimationFrame: unexpected,
      cancelAnimationFrame: unexpected,
      setTimeout: unexpected,
      clearTimeout: unexpected,
    };
    const postMessage = jest.fn().mockResolvedValue(8);
    const paint = jest.fn().mockReturnValue(false);
    const complete = jest.fn();
    const submit = jest.fn(() => sent.promise);
    const stop = playFrames(
      child,
      { postMessage },
      { paint, complete, failed: unexpected },
      {
        submit,
        drain() {
          drainStarted.resolve();
          return presented.promise;
        },
      },
    );
    await Promise.resolve();
    expect(paint).toHaveBeenCalledWith(8);
    expect(submit).toHaveBeenCalledTimes(1);
    sent.resolve(true);
    await drainStarted.promise;
    expect(postMessage.mock.calls).toEqual([["next"]]);
    expect(complete).not.toHaveBeenCalled();
    if (interrupted) stop();
    presented.resolve();
    await presented.promise;
    expect(postMessage.mock.calls).toEqual([["next"], ["stop"]]);
    expect(complete).toHaveBeenCalledTimes(interrupted ? 0 : 1);
  },
);

test("a ready native panel samples by timer when WebKit hides its child document", () => {
  expect(nextAnimationSchedule("hidden", 0)).toEqual({
    kind: "timer",
    delayMs: 8,
    afterDeadline: "sample",
  });
  expect(nextAnimationSchedule("hidden", 40)).toEqual({
    kind: "timer",
    delayMs: 40,
    afterDeadline: "sample",
  });
});

test("visible short deadlines follow the display clock", () => {
  expect(nextAnimationSchedule("visible", 0)).toEqual({
    kind: "frame",
  });
  expect(nextAnimationSchedule("visible", 16)).toEqual({
    kind: "frame",
  });
});

test("visible long deadlines wait on a timer, then return to the display clock", () => {
  expect(nextAnimationSchedule("visible", 40)).toEqual({
    kind: "timer",
    delayMs: 40,
    afterDeadline: "frame",
  });
});

test("an unscheduled deadline stops the clock", () => {
  expect(nextAnimationSchedule("visible", Number.POSITIVE_INFINITY)).toEqual({
    kind: "stopped",
  });
});

test("a bad deadline leaves the pending display intact", () => {
  const document = Object.assign(new EventTarget(), {
    visibilityState: "visible" as const,
  });
  const frames = new Map<number, () => void>();
  let id = 0,
    drawn = 0;
  const clock = {
    document,
    performance: { now: () => 0 },
    requestAnimationFrame(tick: () => void) {
      frames.set(++id, tick);
      return id;
    },
    cancelAnimationFrame(frame: number) {
      frames.delete(frame);
    },
    setTimeout() {
      throw Error("Unexpected timer");
    },
    clearTimeout() {
      throw Error("Unexpected timer");
    },
  };
  const wake = displayWake(clock, clock.performance.now, () => {
    drawn++;
  });
  wake.request(0);
  expect(() => wake.request(NaN)).toThrow(RangeError);
  expect(() => nextAnimationSchedule("hidden", -Infinity)).toThrow(RangeError);
  expect([...frames.keys()]).toEqual([1]);
  frames.get(1)!();
  expect(drawn).toBe(1);
  wake.dispose();
});

test("shared display turns keep cancellation and reentrant requests independent", () => {
  const document = Object.assign(new EventTarget(), {
    visibilityState: "hidden" as const,
  });
  const timers = new Map<number, () => void>();
  let id = 0;
  const clock = displayClock({
    document,
    performance: { now: () => 0 },
    requestAnimationFrame() {
      throw Error("Unexpected display request");
    },
    cancelAnimationFrame() {
      throw Error("Unexpected display request");
    },
    setTimeout(tick) {
      timers.set(++id, tick);
      return id;
    },
    clearTimeout(timer) {
      timers.delete(timer);
    },
  });
  const events: string[] = [];
  function advance() {
    expect(timers.size).toBe(1);
    const [current, run] = Array.from(timers)[0]!;
    timers.delete(current);
    run();
  }
  clock.requestAnimationFrame(() => {
    events.push("first");
    clock.cancelAnimationFrame(other);
    clock.requestAnimationFrame(() => events.push("later"));
  });
  const other = clock.requestAnimationFrame(() => events.push("cancelled"));
  advance();
  expect(events).toEqual(["first"]);
  advance();
  expect(events).toEqual(["first", "later"]);
  expect(timers.size).toBe(0);
});

test("closing between the deadline and the display frame cancels the pending paint", () => {
  const timers: Array<() => void> = [];
  const frames: Array<() => void> = [];
  const cancel = scheduleAnimation(
    {
      document: { visibilityState: "visible" },
      setTimeout: (tick) => timers.push(tick),
      clearTimeout: (id) => timers.splice(id - 1, 1),
      requestAnimationFrame: (tick) => frames.push(tick),
      cancelAnimationFrame: (id) => frames.splice(id - 1, 1),
    },
    40,
    () => {
      throw new Error("paint after close");
    },
  );
  for (const fire of timers) fire();
  expect(frames).toHaveLength(1);
  cancel();
  expect(frames).toHaveLength(0);
});

test("a returning panel and visibility changes keep the original deadline until disposal", () => {
  let now = 9000;
  const document = Object.assign(new EventTarget(), {
    visibilityState: "hidden" as const,
  });
  const timers = new Map<number, number>();
  let sequence = 0;
  const dispose = animatePanel(
    {
      document,
      requestAnimationFrame() {
        throw new Error("A hidden document cannot animate by frame");
      },
      cancelAnimationFrame() {},
      setTimeout(_tick, delay) {
        timers.set(++sequence, delay);
        return sequence;
      },
      clearTimeout(id) {
        timers.delete(id);
      },
    },
    () => now,
    10000,
    () => undefined,
  );
  expect([...timers.values()]).toEqual([1000]);
  now += 400;
  document.dispatchEvent(new Event("visibilitychange"));
  expect([...timers.values()]).toEqual([600]);
  dispose();
  document.dispatchEvent(new Event("visibilitychange"));
  expect(timers.size).toBe(0);
});
