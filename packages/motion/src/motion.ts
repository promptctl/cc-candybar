import { bind, type Fit } from "./admission.js";
import {
  MotionError,
  failure,
  runAll,
  type Camera,
  type Device,
  type Stop,
  type World,
} from "./contract.js";
import { SharedDevice } from "./device.js";
import { display } from "./display.js";
import { Dynamics } from "./dynamics.js";
import { fitted, type Layout } from "./layout.js";
import { configure, type Setup } from "./rules.js";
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
  const properties = configure(install);
  const loop = display(clock, draw);
  const views = new Set<Viewport<K>>();
  let session: Session<K> = { state: "pending" };
  let dynamics: Dynamics<K>;
  let main: Viewport<K>;
  let pendingCostMs = 0;
  let sample = 0;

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

  function wake() {
    if (session.state !== "active") return;
    const loss = device.loss;
    if (loss) {
      stale(loss);
      return;
    }
    try {
      loop.schedule();
    } catch (error) {
      stale(failure("Cannot schedule motion", error));
    }
  }

  function accept(fit: Fit<K>) {
    const start = measure.now();
    try {
      dynamics.fit(fit);
    } catch (cause) {
      // A solver failure can leave partially installed material. A host
      // rejection before installation leaves the previous supports intact.
      dynamics.discard();
      reject(fit.revision, failure("Cannot apply this fit", cause));
      return;
    }
    pendingCostMs += measure.now() - start;
    session = { state: "active", fit };
    publish((view) => view.pending(fit));
    wake();
  }

  function reject(revision: number | null, error: MotionError) {
    loop.cancel();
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
    // [LAW:single-enforcer] A successful presentation sustains motion.
    // This also resumes a world whose first working camera just returned.
    if (
      live() &&
      view.presentation.get().state === "current" &&
      completed.activity === "running"
    )
      wake();
  }

  function draw() {
    const stage = session;
    if (stage.state !== "active") return;
    const { fit } = stage;
    const id = ++sample;
    let completed: Sample<K>;
    try {
      const begin = measure.now();
      const { materials, observation } = dynamics.sample();
      pendingCostMs += measure.now() - begin;
      completed = {
        fit,
        materials,
        frame: {
          revision: fit.revision,
          sample: id,
          ...observation,
          simulationMs: pendingCostMs,
        },
        activity: dynamics.moving ? "running" : "idle",
      };
    } catch (cause) {
      stale(failure("Cannot sample motion", cause));
      return;
    }
    pendingCostMs = 0;
    stage.latest = completed;
    publish((view) => {
      // Queuing an impulse for the next tick does not supersede this
      // completed sample. Every camera still gets to see this tick.
      if (
        stage.latest === completed &&
        view.presentation.get().state !== "stale"
      )
        present(view, completed);
    });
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

  function attach(target: HTMLElement, scale?: number): Camera<K> {
    if (session.state === "disposed")
      throw new MotionError("Motion world is disposed");
    device.assertOpen();
    const view = new Viewport<K>(target, device, scale);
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
      if (views.delete(view)) view.dispose();
    }
    repaint();
    return {
      presentation: view.presentation,
      zoom(value) {
        check();
        view.zoom(value);
        repaint();
      },
      retry: repaint,
      dispose: close,
    };
  }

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
    runAll(cleanup.splice(0).reverse());
  }
  try {
    dynamics = new Dynamics(clock.performance, properties);
    cleanup.push(() => dynamics.dispose());
    main = new Viewport<K>(root, device);
    views.add(main);
    cleanup.push(() => {
      const all = [...views];
      views.clear();
      runAll(all.map((view) => () => view.dispose()));
    });
    cleanup.push(
      bind(layout[fitted], {
        accept,
        reject,
        skipped(revision, reason, error) {
          device.report({ kind: "skipped", root, revision, reason, error });
        },
      }),
    );
  } catch (cause) {
    dispose();
    throw failure("Cannot mount motion", cause);
  }
  return {
    presentation: main.presentation,
    view: attach,
    impulse(key, point, impulse) {
      active();
      const start = measure.now();
      dynamics.kick(key, point, impulse);
      pendingCostMs += measure.now() - start;
      wake();
    },
    retry,
    dispose,
  };
}
