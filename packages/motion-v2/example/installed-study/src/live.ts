import type { Advance, Tick } from "@promptctl/candymotion";
import { failure, q, take, tick } from "./measure.js";
import type { Rapier } from "./rigid-controls.js";
import { createStudy, type StudyReading } from "./study.js";
import type { Variant } from "./stock.js";

export interface HostClock {
  now(): number;
  schedule(delay: number, wake: () => void): () => void;
}

export interface LiveStatus {
  readonly tick: number;
  readonly revision: number;
  readonly nativeSteps: number;
  readonly rate: number;
  readonly backlog: number;
  readonly running: boolean;
  readonly rest: boolean;
  readonly failure?: string;
  readonly repair?: "split" | "pair";
}

export function livePlate(
  rapier: Rapier,
  variant: Variant,
  host: HostClock,
  changed: (status: LiveStatus) => void,
) {
  const study = createStudy(rapier, variant);
  const world = study.world;
  type Repair = {
    readonly tick: number;
    readonly kind: NonNullable<LiveStatus["repair"]>;
    readonly apply: () => void;
  };
  let pending: Repair | undefined = {
    tick: 3,
    kind: "split",
    apply: study.legalRetry,
  };
  const cues = [
    { tick: 1, act: study.commandUpper },
    {
      tick: 8,
      act() {
        pending = { tick: 8, kind: "pair", apply: study.sendPair().repair };
      },
    },
    { tick: 9, act: study.recycleRow },
    { tick: 25, act: study.release },
  ];
  let cursor = 0;
  let running = false;
  let closed = false;
  let refusal: { reason: string; repair?: Repair } | undefined;
  let reportStatus: typeof changed | undefined = changed;
  let through = micros(host.now());
  let cancel: (() => void) | undefined;
  interface View {
    readonly draw: (frame: StudyReading) => void;
    failure?: unknown;
  }
  const views = new Set<View>();
  let latest: StudyReading | undefined;

  function micros(now: number) {
    return Math.round(now * 1000);
  }
  function disarm() {
    const armed = cancel;
    cancel = undefined;
    armed?.();
  }
  function status(): LiveStatus {
    return {
      tick: world.time.tick.value,
      revision: world.revision,
      nativeSteps: study.counts.advances,
      rate: world.time.rate,
      backlog: world.time.backlog,
      running,
      rest: !refusal && !world.time.wake && cursor === cues.length,
      failure: refusal?.reason,
      repair: refusal?.repair?.kind,
    };
  }
  function deadline(): Tick | undefined {
    const next = cues[cursor];
    const wake = world.time.wake?.tick;
    return next && (!wake || next.tick < wake.value) ? tick(next.tick) : wake;
  }
  function schedule() {
    disarm();
    if (closed || refusal || !running) return;
    const next = deadline();
    if (!next) return;
    const delay = world.time.delayUntil(next);
    if (!delay) return;
    const off = host.schedule(Math.max(1, delay.value), () => {
      if (cancel !== off) return;
      cancel = undefined;
      account(host.now());
      refresh();
    });
    cancel = off;
  }
  function commit(report: Advance) {
    if (!report.accepted) {
      refusal = { reason: failure(report) };
      if (
        report.cause === "provider refused" &&
        world.time.backlog &&
        pending?.tick === report.tick.value
      )
        refusal.repair = pending;
      disarm();
      return;
    }
    if (pending && report.tick.value > pending.tick) pending = undefined;
    const cue = cues[cursor];
    if (cue?.tick === world.time.tick.value) {
      cursor++;
      cue.act();
    }
  }
  function account(now: number) {
    const at = micros(now);
    const elapsed = q("host ms", (at - through) / 1000);
    through = at;
    const cue = cues[cursor];
    commit(
      world.time.elapse(
        elapsed,
        cue ? cue.tick - world.time.tick.value : undefined,
      ),
    );
  }
  function refresh() {
    if (closed) return;
    try {
      reportStatus?.(status());
    } catch {
      reportStatus = undefined;
    }
    if (!closed && views.size) {
      const previous = latest;
      const frame = scene();
      if (frame !== previous)
        for (const view of [...views]) if (views.has(view)) notify(view, frame);
    }
    schedule();
  }
  function scene() {
    if (
      latest?.tick !== world.time.tick.value ||
      latest.revision !== world.revision
    )
      latest = study.snapshot();
    return latest;
  }
  function notify(view: View, frame: StudyReading) {
    try {
      view.draw(frame);
    } catch (error) {
      view.failure = error;
      views.delete(view);
    }
  }
  function edit(action: () => void) {
    if (closed || refusal) return;
    if (running) account(host.now());
    if (!refusal) action();
    refresh();
  }

  return {
    status,
    study,
    observe(draw: (frame: StudyReading) => void) {
      const view: View = { draw };
      views.add(view);
      notify(view, scene());
      return {
        unsubscribe: () => {
          views.delete(view);
        },
        get failure() {
          return view.failure;
        },
      };
    },
    play(value: boolean) {
      if (closed || refusal) return;
      if (running) account(host.now());
      through = micros(host.now());
      running = value && !refusal;
      refresh();
    },
    setRate(rate: number) {
      edit(() => {
        take(world.time.setRate(rate));
      });
    },
    step() {
      if (closed || refusal) return;
      running = false;
      through = micros(host.now());
      const delay = world.time.delayUntil(tick(world.time.tick.value + 1));
      if (delay) commit(world.time.elapse(delay, 1));
      refresh();
    },
    retry() {
      const repair = refusal?.repair;
      if (closed || !repair) return;
      repair.apply();
      pending = undefined;
      through = micros(host.now());
      refusal = undefined;
      commit(world.time.elapse(q("host ms", 0), 1));
      refresh();
    },
    strike() {
      edit(study.strike);
    },
    stop() {
      if (closed) return;
      closed = true;
      disarm();
      views.clear();
      take(world.dispose());
    },
  };
}
