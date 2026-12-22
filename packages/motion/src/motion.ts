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
  lastGeneration: number | null;
  image: Image<K>;
}
type Stage<K> =
  | Active<K>
  | Extract<Presentation<K>, { state: "pending" | "failed" | "disposed" }>;

function previous<K>(image: Image<K>) {
  switch (image.state) {
    case "current":
      return image.frame;
    case "stale":
      return image.previous;
    case "pending":
      return null;
  }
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
  const pending = { state: "pending" } as const;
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
    loop.cancel();
    surface.withdraw();
    surface.cancelPress();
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
    if (!device.available) {
      stale(new MotionError("Graphics context unavailable"));
      return;
    }
    try {
      loop.schedule();
    } catch (error) {
      stale(failure("Cannot schedule motion", error));
    }
  }

  function accept(fit: Fit<K>) {
    const prior = session.get();
    const current = prior.state === "active" ? prior : null;
    const before = current?.fit;
    const start = measure.now();
    dynamics.advance(clock.performance.now());
    surface.withdraw();
    let lastGeneration = null;
    if (fit.kind === "retired") {
      surface.cancelPress();
      dynamics.retire();
    } else {
      const { placement } = fit;
      const { generation } = placement;
      lastGeneration = generation;
      if (
        current &&
        before?.kind === "placed" &&
        before.selection === fit.selection &&
        before.placement.key === placement.key
      ) {
        const floor = current.lastGeneration;
        if (generation !== null && floor !== null && generation < floor)
          throw new MotionError("Action generation went backwards");
        lastGeneration = generation ?? floor;
        if (before.placement.generation !== generation) surface.cancelPress();
        dynamics.refit(placement);
      } else {
        surface.cancelPress();
        dynamics.install(placement, properties(placement.key));
      }
    }
    pendingCostMs += measure.now() - start;
    enter({
      state: "active",
      fit,
      lastGeneration,
      image: current?.image ?? pending,
    });
    wake();
  }

  function reject(revision: number | null, error: MotionError) {
    loop.cancel();
    surface.clear();
    dynamics.retire();
    pendingCostMs = 0;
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
      const simulationMs = pendingCostMs + ready - begin;
      pendingCostMs = 0;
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
        simulationMs,
        submissionMs: submitted - ready,
        copyMs: measure.now() - submitted,
      };
    } catch (cause) {
      const error = failure("Cannot draw the motion sample", cause);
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

  const release = device.acquire({
    lost(error) {
      const stage = session.get();
      // The browser can signal loss after a submission already observed it.
      if (stage.state === "active" && stage.image.state !== "stale")
        stale(error);
    },
    restored: wake,
  });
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
  return {
    presentation,
    impulse(key, point, impulse) {
      const stage = session.get();
      if (
        stage.state !== "active" ||
        stage.fit.kind !== "placed" ||
        stage.fit.placement.key !== key
      )
        throw new MotionError(`No fitted control named ${key}`);
      const start = measure.now();
      dynamics.kick(point, impulse, clock.performance.now());
      pendingCostMs += measure.now() - start;
      wake();
    },
    retry() {
      if (session.get().state !== "active")
        throw new MotionError(
          "Retry needs a fit. Publish a new revision first.",
        );
      wake();
    },
    dispose,
  };
}
