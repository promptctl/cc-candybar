import type { Subscription } from "@promptctl/candymotion";
import { result } from "../../result.js";
import type { glasswing } from "./study.js";

type Study = ReturnType<typeof glasswing>;
type Scene = ReturnType<Study["read"]>;

interface Host {
  now(): number;
  schedule(delayMs: number, wake: () => void): () => void;
}

// [LAW:types-are-the-program] A pause keeps the destination. A hold
// requires a specific input before the clock can run again.
type Destination = "reverse" | "retry-reversal" | "right" | "strike" | "done";
type Hold = Destination | "left" | "retry-opening";
type Playback =
  | { until: Destination; running: boolean }
  | { cue: Hold; running: false }
  | { fault: string; running: false };

export interface LiveStatus {
  readonly cue: "start" | "moving" | Hold;
  readonly running: boolean;
  readonly rate: number;
  readonly tick: number;
  readonly revision: number;
  readonly nativeSteps: number;
  readonly backlog: number;
  readonly scene: Scene;
  readonly fault?: string;
}

function observers<T>() {
  const active = new Set<(value: T) => void>();
  return {
    subscribe(show: (value: T) => void, initial?: T): Subscription {
      let failure: Subscription["failure"];
      function unsubscribe() {
        active.delete(send);
      }
      function fail(error: unknown) {
        failure = { error };
        unsubscribe();
      }
      function send(value: T) {
        try {
          const response: unknown = show(value);
          if (response && typeof response === "object" && "then" in response)
            void Promise.resolve(response).catch(fail);
        } catch (error) {
          fail(error);
        }
      }
      active.add(send);
      if (initial !== undefined) send(initial);
      return {
        unsubscribe,
        get failure() {
          return failure;
        },
      };
    },
    publish(value: T) {
      for (const send of [...active]) if (active.has(send)) send(value);
    },
    dispose: () => active.clear(),
  };
}

export function liveSign(
  study: Study,
  host: Host,
  changed: (status: LiveStatus) => void = () => {},
) {
  const { time } = study.world;
  const views = observers<Scene>();
  const panel = observers<LiveStatus>();
  panel.subscribe(changed);
  let scene = study.read();
  let playback: Playback = { until: "reverse", running: false };
  let through = host.now();
  let closed = false;
  let cancel: (() => void) | undefined;

  function status(): LiveStatus {
    return {
      cue:
        "cue" in playback
          ? playback.cue
          : playback.running || scene.tick
            ? "moving"
            : "start",
      running: playback.running,
      rate: time.rate,
      tick: scene.tick,
      revision: scene.revision,
      nativeSteps: study.costs().native.steps,
      backlog: time.backlog,
      scene,
      ...("fault" in playback ? { fault: playback.fault } : {}),
    };
  }
  function waiting(cue: Hold) {
    return !closed && "cue" in playback && playback.cue === cue;
  }
  function hold(cue: Hold) {
    playback = { cue, running: false };
  }
  function run(until: Destination) {
    through = host.now();
    playback = { until, running: true };
  }

  // [LAW:one-source-of-truth] Limit the work at authored boundaries.
  // The installed clock keeps all surplus intervals and partial time.
  function advance(elapsed: number, single = false) {
    if (!("until" in playback)) return;
    const { until } = playback;
    const end =
      until === "strike" || until === "done"
        ? undefined
        : { reverse: 3, "retry-reversal": 4, right: 5 }[until];
    const limit = end === undefined ? undefined : end - time.tick.value;
    const report = study.advance(elapsed, single ? 1 : limit);
    if (!report.accepted) {
      if (
        until === "retry-reversal" &&
        report.cause === "incompatible endpoint"
      )
        return hold(until);
      throw Error(report.cause);
    }
    if (end === undefined ? !time.wake : report.tick.value === end) hold(until);
  }
  function elapsed() {
    const now = host.now();
    const span = now - through;
    through = now;
    return span;
  }
  function disarm() {
    const stop = cancel;
    cancel = undefined;
    stop?.();
  }
  function schedule() {
    disarm();
    if (!playback.running) return;
    const wake = time.wake;
    if (!wake) throw Error("no physical deadline before the next cue");
    // The clock requested a span from the last charged instant. Native
    // work and observation delivery can already have spent part of it.
    const span = wake.delay.value;
    const rounded = Math.ceil(through + span);
    const deadline = rounded - through < span ? rounded + 1 : rounded;
    const delay = Math.max(0, Math.ceil(deadline - host.now()));
    const remove = host.schedule(delay, () => {
      if (cancel !== stop) return;
      cancel = undefined;
      update(() => advance(elapsed()));
    });
    // A host can reuse a cancellation function across requests.
    const stop = () => remove();
    cancel = stop;
  }
  function update(work: () => void) {
    if (closed || "fault" in playback) return;
    const previous = scene;
    try {
      work();
      scene = study.read();
      schedule();
    } catch (error) {
      disarm();
      playback = {
        fault: error instanceof Error ? error.message : String(error),
        running: false,
      };
      // A terminal result also stops world.read. The accepted prefix has
      // already reached the journal and the authored selections.
      scene = study.retained(scene.goals);
    }
    if (scene.tick !== previous.tick || scene.revision !== previous.revision)
      views.publish(scene);
    panel.publish(status());
  }

  return {
    status,
    observe(show: (scene: Scene) => void): Subscription {
      if (closed) throw Error("the sign is closed");
      return views.subscribe(show, scene);
    },
    play(running: boolean) {
      if (!("until" in playback) || running === playback.running) return;
      const { until } = playback;
      update(() => {
        if (running) return run(until);
        playback = { until, running: false };
        advance(elapsed());
      });
    },
    step() {
      if (!("until" in playback)) return;
      update(() => {
        const tick = time.tick.value;
        if (playback.running) {
          playback.running = false;
          advance(elapsed(), true);
        }
        if (time.tick.value === tick) {
          const delay = time.delayUntil({
            unit: "simulation tick",
            value: tick + 1,
          });
          if (delay) advance(delay.value, true);
        }
      });
    },
    reverse() {
      if (!waiting("reverse")) return;
      update(() => {
        study.reverse();
        run("retry-reversal");
      });
    },
    openLeft() {
      if (!waiting("left")) return;
      update(() => {
        result(study.openLeft());
        run("right");
      });
    },
    openRight() {
      if (!waiting("right")) return;
      update(() => {
        study.openRight();
        hold("retry-opening");
      });
    },
    retry() {
      if (waiting("retry-opening")) {
        return update(() => {
          result(study.retry());
          run("strike");
        });
      }
      if (!waiting("retry-reversal")) return;
      update(() => {
        result(study.retry());
        hold("left");
      });
    },
    joinGlass() {
      update(() => {
        if (playback.running) advance(elapsed());
        result(study.joinGlass());
      });
    },
    setRate(value: number) {
      update(() => {
        if (playback.running) advance(elapsed());
        else if (waiting("strike")) result(study.advance(elapsed()));
        result(study.rate(value));
      });
    },
    strike() {
      if (!waiting("strike")) return;
      update(() => {
        // The free wing is asleep. Its quiet time belongs to this same world.
        result(study.advance(elapsed()));
        result(study.strike());
        run("done");
      });
    },
    dispose() {
      if (closed) return;
      closed = true;
      playback.running = false;
      disarm();
      panel.dispose();
      views.dispose();
      result(study.dispose());
    },
  };
}
