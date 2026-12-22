import { bind, type Fit } from "./admission.js";
import {
  MotionError,
  failure,
  runAll,
  signal,
  type Device,
  type Frame,
  type Presentation,
  type Stop,
  type World,
} from "./contract.js";
import { SharedDevice } from "./device.js";
import { display } from "./display.js";
import { Dynamics } from "./dynamics.js";
import { fitted, type Layout } from "./layout.js";
import { configure, type Setup } from "./rules.js";
import { Surface } from "./surface.js";

type Image<K> = Extract<
  Presentation<K>,
  { state: "pending" | "current" | "stale" }
>;
interface Active<K> {
  state: "active";
  fit: Fit<K>;
  image: Image<K>;
}
type Stage<K> =
  | Active<K>
  | Extract<Presentation<K>, { state: "pending" | "failed" | "disposed" }>;

function previous<K>(image: Image<K>) {
  return image.state === "current" ? image.frame : image.previous;
}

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
  const pending = { state: "pending", previous: null } as const;
  const session = signal<Stage<K>>(pending);
  let pendingCostMs = 0;
  let sample = 0;

  // [LAW:types-are-the-program] The visible image belongs to the active
  // fit. A new host revision can replace its target before its first paint.
  const presentation = {
    get(): Presentation<K> {
      const stage = session.get();
      return stage.state === "active" ? stage.image : stage;
    },
    subscribe(refresh: () => void) {
      let seen = presentation.get();
      return session.subscribe(() => {
        const value = presentation.get();
        if (seen === value) return;
        seen = value;
        refresh();
      });
    },
  };

  function fault(revision: number | null, error: MotionError) {
    device.report({ kind: "fault", root, revision, error });
  }

  function enter(stage: Stage<K>) {
    try {
      session.set(stage);
    } catch (cause) {
      fault(
        stage.state === "active" ? stage.fit.revision : null,
        failure("Presentation observer failed", cause),
      );
    }
  }

  function skipped(revision: number, reason: string, error?: MotionError) {
    device.report({ kind: "skipped", root, revision, reason, error });
  }

  function stale(error: MotionError) {
    const stage = session.get();
    if (stage.state !== "active") return;
    if (stage.image.state === "stale" && stage.image.error === error) return;
    loop.cancel();
    surface.hide();
    const image = {
      state: "stale" as const,
      previous: previous(stage.image),
      error,
    };
    enter({ ...stage, image });
    fault(stage.fit.revision, error);
  }

  function wake() {
    if (session.get().state !== "active") return;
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

  function apply(fit: Fit<K>, before?: Fit<K>) {
    dynamics.advance(clock.performance.now());
    surface.withdraw();
    if (fit.kind === "retired") {
      surface.cancelPress();
      dynamics.retire();
    } else if (
      before?.kind === "placed" &&
      before.selection === fit.selection &&
      before.placement.key === fit.placement.key
    ) {
      if (before.placement.generation !== fit.placement.generation)
        surface.cancelPress();
      dynamics.refit(fit.placement);
    } else {
      surface.cancelPress();
      dynamics.install(fit.placement, properties(fit.placement.key));
    }
  }

  function accept(fit: Fit<K>) {
    const prior = session.get();
    const current = prior.state === "active" ? prior : null;
    const start = measure.now();
    try {
      apply(fit, current?.fit);
    } catch (cause) {
      reject(fit.revision, failure("Cannot apply this fit", cause));
      return;
    }
    pendingCostMs += measure.now() - start;
    const old = current?.image ?? pending;
    const image =
      old.state === "pending" ||
      (old.state === "stale" && old.error === device.loss)
        ? old
        : { state: "pending" as const, previous: previous(old) };
    enter({ state: "active", fit, image });
    wake();
  }

  function reject(revision: number | null, error: MotionError) {
    loop.cancel();
    surface.clear();
    dynamics.retire();
    enter({ state: "failed", revision, error });
    fault(revision, error);
  }

  function draw() {
    const stage = session.get();
    if (stage.state !== "active") return;
    const { fit } = stage;
    const { revision } = fit;
    const id = ++sample;
    const superseded = () =>
      session.get() !== stage || id !== sample || loop.queued;
    let frame: Frame<K>;
    try {
      const begin = measure.now();
      dynamics.advance(clock.performance.now());
      const observation = dynamics.sample(
        fit.kind === "placed" ? fit.placement.key : null,
      );
      const ready = measure.now();
      // Charge all simulation since the last commit, including work whose
      // image was superseded before it could reach the screen.
      pendingCostMs += ready - begin;
      surface.withdraw();
      const area =
        fit.kind === "placed"
          ? surface.submit(fit.placement, observation.pieces)
          : null;
      const submitted = measure.now();
      if (superseded()) {
        skipped(revision, "Superseded during drawing");
        return;
      }
      if (area) surface.commit(area);
      else surface.clear();
      frame = {
        revision,
        sample: id,
        ...observation,
        simulationMs: pendingCostMs,
        submissionMs: submitted - ready,
        copyMs: measure.now() - submitted,
      };
      pendingCostMs = 0;
    } catch (cause) {
      const error =
        device.loss ?? failure("Cannot draw the motion sample", cause);
      if (superseded())
        skipped(revision, "Superseded submission failed", error);
      else stale(error);
      return;
    }
    const moving = dynamics.moving;
    enter({
      ...stage,
      image: { state: "current", frame, activity: moving ? "running" : "idle" },
    });
    if (moving) wake();
  }

  const release = device.acquire({ lost: stale, restored: wake });
  let dynamics: Dynamics<K>;
  let surface: Surface<K>;
  // [LAW:one-source-of-truth] Rollback and normal unmount unwind the same
  // acquisitions, including a host subscription whose first read fails.
  const cleanup: Stop[] = [release];
  function dispose() {
    if (session.get().state === "disposed") return;
    runAll([
      () => enter({ state: "disposed" }),
      loop.cancel,
      ...cleanup.splice(0).reverse(),
    ]);
  }

  try {
    dynamics = new Dynamics();
    cleanup.push(() => dynamics.dispose());
    surface = new Surface(root, device);
    cleanup.push(() => surface.dispose());
    cleanup.push(bind(layout[fitted], { accept, reject, skipped }));
  } catch (error) {
    dispose();
    throw failure("Cannot mount motion", error);
  }
  function active() {
    const stage = session.get();
    if (stage.state !== "active")
      throw new MotionError(`Motion world is ${stage.state}`);
    return stage;
  }

  return {
    presentation,
    impulse(key, point, impulse) {
      const stage = active();
      if (stage.fit.kind !== "placed" || stage.fit.placement.key !== key)
        throw new MotionError(`No fitted control named ${key}`);
      const start = measure.now();
      dynamics.kick(point, impulse, clock.performance.now());
      pendingCostMs += measure.now() - start;
      wake();
    },
    retry() {
      active();
      wake();
    },
    dispose,
  };
}
