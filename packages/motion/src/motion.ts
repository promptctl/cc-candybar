import { emission } from "./edit.js";
import { events } from "./events.js";
import { bind, type Fit } from "./admission.js";
import {
  MotionError,
  failure,
  runAll,
  type Camera,
  type Milestone,
  type Stop,
} from "./contract.js";
import { SharedDevice } from "./device.js";
import { display } from "./display.js";
import { Dynamics } from "./dynamics.js";
import { fitted, type Layout, type Sheet } from "./layout.js";
import type { Setup } from "./rules.js";
import type { Device, World } from "./browser.js";
import { groups } from "./groups.js";
import { inkTimeline, presentInk } from "./ink.js";
import { history } from "./history.js";
import { timeline } from "./time.js";
import { requireStrike } from "./values.js";
import type { PickGrip } from "./surface.js";
import { Viewport, type Sample } from "./view.js";

// [LAW:types-are-the-program] Only the active fit owns a completed sample.
type Session<K> =
  | { state: "pending" | "disposed" }
  | { state: "failed"; revision: number | null; error: MotionError }
  | { state: "active"; fit: Fit<K>; latest?: Sample<K> };

export function motion<K extends string>(
  layout: Layout<K>,
  requested: Device,
  install: (setup: Setup<K>) => void,
): World<K> {
  if (!(requested instanceof SharedDevice))
    throw new MotionError("Expected a motion device");
  const device = requested;
  const { measure } = device;
  const { root, clock } = layout;
  const milestones = events<Milestone>();
  const time = timeline(clock.performance);
  const loop = display(clock, draw);
  const views = new Set<Viewport<K>>();
  const inputs = new Set<() => void>();
  let session: Session<K> = { state: "pending" };
  let dynamics: Dynamics<K, Sheet>;
  let main: Viewport<K>;
  let pendingCostMs = 0;
  let sampleRequested = false;
  let sample = 0;
  let version = 0;

  // [LAW:no-ambient-temporal-coupling] Each publication can reenter. A newer revision or an
  // unmount owns every subsequent display, including the remaining views.
  function publish(change: (view: Viewport<K>) => void) {
    const stage = session;
    for (const view of [...views]) {
      if (stage !== session) break;
      if (views.has(view)) change(view);
    }
  }

  function stale(error: MotionError) {
    const stage = session;
    if (stage.state !== "active") return;
    loop.cancel();
    publish((view) => view.stale(stage.fit.revision, error));
  }

  function wake(sampling = true) {
    if (session.state !== "active" || dynamics.suspended) return;
    const loss = device.loss;
    if (loss) {
      stale(loss);
      return;
    }
    sampleRequested ||= sampling;
    try {
      loop.schedule();
    } catch (error) {
      stale(failure("Cannot schedule motion", error));
    }
  }

  function update<T>(change: (now: number) => T) {
    version++;
    const start = measure.now();
    try {
      return change(time.now());
    } finally {
      pendingCostMs += measure.now() - start;
    }
  }

  function accept(fit: Fit<K>) {
    try {
      update((now) => dynamics.fit(now, fit));
      if (fit.kind !== "refit") {
        inputs.clear();
        changes.reset();
      }
    } catch (cause) {
      // A solver failure can leave partially installed material. A host
      // rejection before installation leaves the previous supports intact.
      dynamics.discard();
      changes.reset();
      reject(fit.revision, failure("Cannot apply this fit", cause));
      return;
    }
    session = { state: "active", fit };
    publish((view) => view.pending(fit));
    wake();
  }

  function reject(revision: number | null, error: MotionError) {
    loop.cancel();
    inputs.clear();
    session = { state: "failed", revision, error };
    publish((view) => view.reject(revision, error));
    device.report({ kind: "fault", root, revision, error });
  }

  function present(view: Viewport<K>, completed: Sample<K>) {
    const live = () =>
      session.state === "active" &&
      session.latest === completed &&
      views.has(view);
    view.paint(completed, live);
    // [LAW:single-enforcer] Losing a camera can release a sleeping grip.
    // Keep ink and physics running only while a camera displays this sample.
    if (!live() || (completed.activity === "idle" && !dynamics.active)) return;
    for (const camera of views) {
      const shown = camera.presentation.get();
      if (
        shown.state === "current" &&
        shown.frame.sample === completed.frame.sample
      )
        return wake();
    }
  }

  function drawRequested() {
    if (!sampleRequested) return;
    sampleRequested = false;
    sampleFrame();
  }

  function draw() {
    if (!inputs.size) return drawRequested();
    // [LAW:no-ambient-temporal-coupling] A commit replaces the solver.
    // Resolve the active stage after input, at the very same physical date.
    time.batch(() => {
      for (const run of [...inputs]) {
        if (session.state !== "active" || dynamics.suspended) return;
        if (!inputs.delete(run)) continue;
        try {
          run();
        } catch (error) {
          device.report({
            kind: "fault",
            root,
            revision: revision(),
            error: failure("Cannot apply frame input", error),
          });
        }
      }
      if (session.state === "active" && !dynamics.suspended) {
        // [LAW:single-enforcer] This sample already includes any redraw
        // requested by these commands. Keep newly queued frame input.
        if (!inputs.size) loop.cancel();
        drawRequested();
      }
    });
  }

  function sampleFrame() {
    const stage = session;
    if (stage.state !== "active") return;
    const { fit } = stage;
    const id = ++sample;
    let completed: Sample<K>;
    try {
      const { materials, observation, animating } = update((now) => {
        const { materials, observation } = dynamics.sample(now);
        const animating = presentInk(materials, dynamics.acceptedTime);
        return { materials, observation, animating };
      });
      completed = {
        fit,
        materials,
        frame: {
          revision: fit.revision,
          sample: id,
          ...observation,
          simulationMs: pendingCostMs,
        },
        activity: animating || dynamics.active ? "running" : "idle",
      };
    } catch (cause) {
      stale(failure("Cannot sample motion", cause));
      return;
    }
    pendingCostMs = 0;
    stage.latest = completed;
    publish((view) => {
      view.recheckGrip();
      // Queuing an impulse for the next tick does not supersede this
      // completed sample. Every camera still gets to see this tick.
      if (
        stage.latest === completed &&
        view.presentation.get().state !== "stale"
      )
        present(view, completed);
    });
    // [LAW:no-ambient-temporal-coupling] A listener may commit a new
    // reading. The entire solved batch still belongs to the sample.
    if (completed.frame.milestones.length)
      runAll(
        completed.frame.milestones.map((event) => () => {
          if (session.state !== "disposed") milestones.emit(event);
        }),
      );
  }

  function active() {
    if (session.state !== "active")
      throw new MotionError(`Motion world is ${session.state}`);
    return session;
  }

  function retry() {
    const stage = active();
    layout[fitted].remeasure?.();
    if (session !== stage) return;
    publish((view) => {
      if (view.presentation.get().state === "stale") view.pending(stage.fit);
    });
    wake();
  }

  function open() {
    if (session.state === "disposed")
      throw new MotionError("Motion world is disposed");
  }

  // [LAW:one-source-of-truth] The camera supplies a point, never an event
  // timestamp or a velocity. Captures use the same timeline as fit and kick.
  const pick: PickGrip<K> = (point) => {
    if (session.state !== "active" || dynamics.suspended || !point.interactive)
      return;
    // [LAW:effects-at-boundaries] The camera retains the identity of the
    // pull. Its spring may now be owned by a reconstructed solver or remnant.
    const { key, partId, uv } = point;
    const id = dynamics.pick({ key, partId, uv })?.id;
    if (id === undefined) return;
    const hand = () => dynamics.grip(key, id);
    return {
      get valid() {
        return session.state !== "disposed" && !!hand();
      },
      move(target) {
        if (update((now) => hand()?.move(now, target))) wake();
      },
      release(reason) {
        if (session.state === "disposed") return;
        const released = update((now) => hand()?.release(now));
        if (released && reason === "input") wake();
      },
    };
  };

  function attach(target: HTMLElement, scale?: number): Camera<K> {
    open();
    device.assertOpen();
    const view = new Viewport<K>(target, device, pick, scale);
    views.add(view);
    function check() {
      if (!views.has(view)) throw new MotionError("Camera is disposed");
    }
    function repaint() {
      check();
      const stage = session;
      if (stage.state === "failed") view.reject(stage.revision, stage.error);
      if (stage.state !== "active") return;
      const last = stage.latest;
      if (!last) {
        view.pending(stage.fit);
        wake();
        return;
      }
      present(view, last);
    }
    function close() {
      if (!views.delete(view)) return;
      view.cancelPress();
      view.dispose();
    }
    repaint();
    return {
      presentation: view.presentation,
      hit: view.hit,
      zoom(value) {
        check();
        view.zoom(value);
        repaint();
      },
      retry: repaint,
      dispose: close,
    };
  }

  function revision() {
    switch (session.state) {
      case "active":
        return session.fit.revision;
      case "failed":
        return session.revision;
      default:
        return null;
    }
  }

  const behaviors = groups<K>({
    apply(next) {
      open();
      return update((now) => dynamics.configure(now, next.claims));
    },
    published(changed) {
      for (const view of views) view.recheckGrip();
      if (changed) wake();
    },
    fault(source, error) {
      device.report({
        kind: "fault",
        root,
        source,
        revision: revision(),
        error,
      });
    },
    deliver(source, keys, impulse) {
      const context = { root, source, revision: revision() };
      const suspended = session.state !== "active" || dynamics.suspended;
      // [LAW:no-ambient-temporal-coupling] A source has one world date
      // even with multiple installed recipients. A report can reenter.
      try {
        const missed = suspended
          ? keys
          : update((now) => dynamics.push(now, keys, impulse));
        return () => {
          if (missed.length < keys.length) wake();
          for (const key of missed)
            device.report({
              ...context,
              kind: "skipped",
              reason: suspended
                ? `Suspended kick on ${key}`
                : `No moving support for kick on ${key}`,
            });
        };
      } catch (cause) {
        const error = failure("Cannot deliver motion input", cause);
        return () => device.report({ ...context, kind: "fault", error });
      }
    },
  });

  const changes = history<K>(
    {
      update,
      live: () => dynamics,
      version: () => version,
      layout() {
        const { fit } = active();
        if (dynamics.suspended || fit.kind === "retired")
          throw new MotionError("Physical edits require a live layout");
        return fit;
      },
      publish(next) {
        const { fit } = active();
        const previous = dynamics;
        dynamics = next;
        // [LAW:one-source-of-truth] No camera can repaint a sample from
        // the abandoned solver or finish an action pressed on that sample.
        session = { state: "active", fit };
        previous.dispose();
        publish((view) => view.reconnect());
        publish((view) => view.pending(fit));
        wake();
      },
    },
    behaviors,
  );

  const release = device.acquire({
    lost: stale,
    restored() {
      if (session.state === "active") retry();
    },
  });
  // [LAW:no-ambient-temporal-coupling] Seal inputs before invoking cleanup
  // or any observer.
  // [LAW:one-source-of-truth] Rollback and unmount unwind the same acquisitions.
  const cleanup: Stop[] = [release, loop.cancel];
  function dispose() {
    if (session.state === "disposed") return;
    session = { state: "disposed" };
    inputs.clear();
    runAll(cleanup.splice(0).reverse());
  }
  try {
    dynamics = new Dynamics<K, Sheet>(undefined, inkTimeline);
    cleanup.push(() => dynamics.dispose());
    main = new Viewport<K>(root, device, pick);
    views.add(main);
    cleanup.push(() => {
      const all = [...views];
      views.clear();
      runAll(all.map((view) => () => view.dispose()));
    });
    cleanup.push(behaviors.dispose);
    cleanup.push(changes.dispose);
    cleanup.push(
      bind(
        layout[fitted],
        {
          accept,
          reject,
          skipped(revision, reason, error) {
            device.report({ kind: "skipped", root, revision, reason, error });
          },
        },
        () => install({ use: behaviors.use, select: behaviors.select }),
      ),
    );
  } catch (cause) {
    dispose();
    throw failure("Cannot mount motion", cause);
  }
  return {
    ...changes.editor,
    milestones,
    presentation: main.presentation,
    hit: main.hit,
    view: attach,
    use: behaviors.use,
    select: behaviors.select,
    batch(commands) {
      open();
      time.batch(commands);
    },
    beforeFrame(commands, sampling = "always") {
      if (active().fit.kind === "retired")
        throw new MotionError("Frame input requires a live layout");
      const run = () => {
        sampleRequested ||= sampling === "always";
        commands();
      };
      inputs.add(run);
      wake(false);
      return () => inputs.delete(run);
    },
    suspend() {
      open();
      update((now) => dynamics.pause(now));
      loop.cancel();
      for (const view of views) view.cancelPress();
      let held = true;
      return () => {
        if (!held || session.state === "disposed") return;
        update((now) => dynamics.resume(now));
        held = false;
        wake();
      };
    },
    emit(into, items, options) {
      active();
      if (dynamics.suspended)
        throw new MotionError("Motion world is suspended");
      const batch = emission(into, items, options);
      update((now) =>
        dynamics.deposit(now, batch.population, batch.samples, batch.options),
      );
      wake();
    },
    impulse(key, point, impulse) {
      active();
      if (dynamics.suspended)
        throw new MotionError("Motion world is suspended");
      requireStrike(point, impulse);
      update((now) => dynamics.kick(now, key, point, impulse));
      for (const view of views) view.recheckGrip();
      wake();
    },
    retry,
    dispose,
  };
}
