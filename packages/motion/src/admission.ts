import { MotionError, failure, runAll, type Reading } from "./contract.js";
import type { LayoutCommit, Placement } from "./layout.js";

interface Binding<K> {
  readonly key: K;
  readonly selection: string;
}

export type Fit<K> =
  | { kind: "retired"; revision: number }
  | {
      kind: "placed";
      binding: Binding<K>;
      revision: number;
      placement: Placement<K>;
    };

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
  let last: { binding: Binding<K>; generation: number | null } | null = null;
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
      last = null;
      receiver.accept({ kind: "retired", revision });
      return;
    }
    const { selection } = commit;
    let placement: Placement<K>;
    try {
      placement = commit.prepare();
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
    const { key, generation } = placement;
    const same =
      last && last.binding.selection === selection && last.binding.key === key
        ? last
        : null;
    const floor = same?.generation ?? null;
    if (generation !== null && floor !== null && generation < floor) {
      receiver.reject(
        revision,
        new MotionError("Action generation went backwards"),
      );
      return;
    }
    const binding = same?.binding ?? { key, selection };
    last = { binding, generation: generation ?? floor };
    receiver.accept({ kind: "placed", revision, binding, placement });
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
