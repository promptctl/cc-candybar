import {
  MotionError,
  failure,
  signal,
  type Device,
  type Frame,
  type Presentation,
  type Stop,
  type Vec,
  type World,
} from "./contract.js";
import { SharedDevice } from "./device.js";
import { Dynamics } from "./dynamics.js";
import type { LayoutCommit, Layout, Placement, Stamp } from "./layout.js";
import { configure, type Setup } from "./rules.js";
import { Surface } from "./surface.js";

type Fit<K> = Stamp & { placement: Placement<K> | null };

export function motion<K extends string>(
  layout: Layout<K>,
  requested: Device,
  install: (setup: Setup<K>) => void,
): World<K> {
  if (!(requested instanceof SharedDevice))
    throw new MotionError("Expected a motion device");
  const device = requested;
  const properties = configure(install);
  const { root, clock, commits } = layout;
  const measure = root.ownerDocument.defaultView!.performance;
  const presentation = signal<Presentation<K>>({ state: "pending" });
  let lastFrame: Frame<K> | null = null;
  let fit: Fit<K> | null = null;
  let revision = -1,
    generation = -1,
    sample = 0;
  let pending: number | null = null;
  let disposed = false;
  let version = 0;
  let simulationMs = 0;
  const release = device.acquire({
    lost: (error) => {
      if (!disposed && fit) stale(error);
    },
    restored: () => {
      if (!disposed && fit) schedule();
    },
  });
  let dynamics: Dynamics<K>;
  let surface: Surface<K>;
  // [LAW:one-source-of-truth] Rollback and normal unmount unwind the same
  // acquisitions. A failed initial read also releases the subscription.
  const cleanup: Stop[] = [release];
  function dispose() {
    if (disposed) return;
    disposed = true;
    cancel();
    for (const stop of cleanup.reverse()) stop();
    cleanup.length = 0;
    fit = null;
    lastFrame = null;
    presentation.set({ state: "disposed" });
  }
  try {
    dynamics = new Dynamics();
    cleanup.push(() => dynamics.dispose());
    surface = new Surface(root, device);
    cleanup.push(() => surface.dispose());
    cleanup.push(commits.subscribe(refresh));
    admit(commits.get());
  } catch (error) {
    dispose();
    throw failure("Cannot mount motion", error);
  }

  function cancel() {
    if (pending !== null) clock.cancelAnimationFrame(pending);
    pending = null;
  }

  function schedule() {
    if (!disposed && pending === null && device.available)
      pending = clock.requestAnimationFrame(draw);
  }

  function stale(error: MotionError) {
    version++;
    cancel();
    surface.withdraw();
    presentation.set({ state: "stale", previous: lastFrame, error });
  }

  function skip(revision: number, reason: string) {
    device.report({ kind: "skipped", revision, reason });
  }

  function reject(cause: unknown) {
    const error = failure("Cannot present this fit", cause);
    version++;
    cancel();
    surface.clear();
    dynamics.install(null, properties);
    fit = null;
    generation = -1;
    lastFrame = null;
    simulationMs = 0;
    presentation.set({ state: "failed", error });
    device.report({ kind: "fault", error });
  }

  function refresh() {
    if (disposed) return;
    let commit;
    try {
      commit = commits.get();
    } catch (error) {
      reject(error);
      return;
    }
    admit(commit);
  }

  function admit(commit: LayoutCommit<K>) {
    if (commit.state === "pending") return;
    if (!Number.isSafeInteger(commit.revision) || commit.revision < 0) {
      reject(new MotionError("Expected a nonnegative revision"));
      return;
    }
    if (commit.revision <= revision) {
      skip(commit.revision, "Older or repeated revision");
      return;
    }
    revision = commit.revision;
    if (commit.state === "failed") {
      reject(commit.error);
      return;
    }
    try {
      const next = commit.prepare();
      // [LAW:effects-at-boundaries] A host action resolver can synchronously
      // deliver a newer fit or unmount. No partial binding has escaped yet.
      if (disposed || revision !== commit.revision) {
        skip(commit.revision, "Superseded while resolving actions");
        return;
      }
      const same =
        next !== null &&
        fit?.placement?.key === next.key &&
        fit.selection === commit.selection;
      if (same && next.generation !== null && next.generation < generation)
        throw new MotionError("Action generation went backwards");
      surface.withdraw(same && next.generation === fit?.placement?.generation);
      const start = measure.now();
      dynamics.advance(clock.performance.now());
      if (same) dynamics.refit(next);
      else dynamics.install(next, properties);
      simulationMs += measure.now() - start;
      generation = next?.generation ?? (same ? generation : -1);
      fit = { selection: commit.selection, revision, placement: next };
      version++;
      if (device.available) schedule();
      else stale(new MotionError("Graphics context unavailable"));
    } catch (error) {
      if (!disposed && commit.revision === revision) reject(error);
      else skip(commit.revision, "Superseded fit failed");
    }
  }

  function draw() {
    pending = null;
    if (disposed || !fit) return;
    const { revision, placement } = fit;
    const started = version;
    const id = ++sample;
    try {
      const begin = measure.now();
      dynamics.advance(clock.performance.now());
      const observation = dynamics.sample();
      const ready = measure.now();
      const elapsed = simulationMs + ready - begin;
      simulationMs = 0;
      surface.withdraw(true);
      if (placement) surface.submit(placement, observation.pieces);
      const submitted = measure.now();
      if (disposed || version !== started || id !== sample) {
        skip(revision, "Superseded during drawing");
        return;
      }
      if (placement) surface.commit();
      else surface.clear();
      const copied = measure.now();
      lastFrame = {
        revision,
        sample: id,
        ...observation,
        simulationMs: elapsed,
        submissionMs: submitted - ready,
        copyMs: copied - submitted,
      };
      if (dynamics.moving) schedule();
      presentation.set({
        state: "current",
        frame: lastFrame,
        activity: dynamics.moving ? "running" : "idle",
      });
    } catch (cause) {
      if (disposed || started !== version) {
        skip(revision, "Superseded submission failed");
        return;
      }
      const error = failure("Cannot draw the motion sample", cause);
      stale(error);
      device.report({ kind: "fault", error });
    }
  }

  function live() {
    if (disposed) throw new MotionError("World is disposed");
  }

  return {
    presentation: { get: presentation.get, subscribe: presentation.subscribe },
    impulse(key: K, point: Vec, impulse: Vec) {
      live();
      if (fit?.placement?.key !== key)
        throw new MotionError(`No fitted control named ${key}`);
      const start = measure.now();
      dynamics.kick(point, impulse, clock.performance.now());
      simulationMs += measure.now() - start;
      version++;
      schedule();
    },
    retry() {
      live();
      if (fit) schedule();
    },
    dispose,
  };
}
