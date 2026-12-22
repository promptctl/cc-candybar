import { MotionError, failure, runAll, type Reading } from "./contract.js";
import type { LayoutCommit, Placement } from "./layout.js";

export interface Binding {
  readonly source?: object;
  readonly generation: number;
}
export interface Fit<K> {
  readonly revision: number;
  readonly selection: string | null;
  readonly placements: ReadonlyMap<K, Placement | null>;
  readonly inputs: ReadonlyMap<K, Binding>;
}

interface Receiver<K> {
  accept(fit: Fit<K>): void;
  reject(revision: number | null, error: MotionError): void;
  skipped(revision: number, reason: string, error?: MotionError): void;
}

// [LAW:single-enforcer] Invalidate older proposals before calling the host
// for actions. A callback may publish another fit or dispose the mount. A
// failed revision is terminal too, so a late replay cannot resurrect it.
export function bind<K>(
  commits: Reading<LayoutCommit<K>>,
  receiver: Receiver<K>,
) {
  let offered = -1;
  let closed = false;
  // [LAW:one-source-of-truth] A failed revision withdraws the image, but
  // the binding only ends on retirement or a different selection/key.
  let lastSelection: string | null = null;
  let history = new Map<K, Binding>();
  function admit(commit: LayoutCommit<K>) {
    if (closed || commit.state === "pending") return;
    const { revision } = commit;
    if (!Number.isSafeInteger(revision) || revision < 0) {
      receiver.reject(null, new MotionError("Expected a nonnegative revision"));
      return;
    }
    if (revision <= offered) {
      receiver.skipped(revision, "Older or repeated revision");
      return;
    }
    offered = revision;
    if (commit.state === "failed") {
      receiver.reject(revision, failure("Host rejected the fit", commit.error));
      return;
    }
    if (commit.state === "retired") {
      lastSelection = null;
      history.clear();
      receiver.accept({
        revision,
        selection: null,
        placements: new Map(),
        inputs: new Map(),
      });
      return;
    }
    const { selection } = commit;
    let placements: ReadonlyMap<K, Placement | null>;
    const inputs = new Map<K, Binding>();
    const next = new Map<K, Binding>();
    try {
      placements = commit.prepare();
      for (const [key, placement] of placements) {
        const prior =
          lastSelection === selection ? history.get(key) : undefined;
        const generation = placement?.generation;
        if (generation === null || generation === undefined) {
          if (prior) next.set(key, prior);
          continue;
        }
        if (!Number.isSafeInteger(generation) || generation < 0)
          throw new MotionError("Expected a nonnegative action generation");
        const source = placement?.source;
        const previous = prior?.source === source ? prior : undefined;
        if (previous && generation < previous.generation)
          throw new MotionError("Action generation went backwards");
        const binding =
          previous?.generation === generation
            ? previous
            : { source, generation };
        next.set(key, binding);
        inputs.set(key, binding);
      }
    } catch (cause) {
      const error = failure("Cannot present this fit", cause);
      if (closed || revision !== offered)
        receiver.skipped(revision, "Superseded fit failed", error);
      else receiver.reject(revision, error);
      return;
    }
    if (closed || revision !== offered) {
      receiver.skipped(revision, "Superseded while resolving actions");
      return;
    }
    history = next;
    lastSelection = selection;
    receiver.accept({ revision, selection, placements, inputs });
  }

  const stop = commits.subscribe(() => {
    if (closed) return;
    let commit;
    try {
      commit = commits.get();
    } catch (cause) {
      if (!closed)
        receiver.reject(null, failure("Cannot read host fit", cause));
      return;
    }
    admit(commit);
  });
  try {
    admit(commits.get());
  } catch (cause) {
    runAll([
      stop,
      () => {
        throw cause;
      },
    ]);
  }
  return () => {
    closed = true;
    stop();
  };
}
