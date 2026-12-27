import { MotionError, failure, runAll, type Reading } from "./contract.js";
import type { MaterialFit, Retired } from "./geometry.js";
import type { LayoutCommit, Member, Placement, Sheet } from "./layout.js";

export interface Binding {
  readonly source: Placement["source"];
  readonly generation: number;
}

interface Input {
  readonly binding: Binding;
  readonly actionAt: Placement["actionAt"];
}

// [LAW:types-are-the-program] Retirement has neither a drawing nor inputs.
// Only this boundary decides whether the drawing replaces its predecessor.
export type Fit<K> = { readonly revision: number } & (
  | Retired
  | (MaterialFit<K, Sheet> & { readonly inputs: ReadonlyMap<K, Input> })
);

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
  install: () => void,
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
      receiver.accept({ revision, kind: "retired" });
      return;
    }
    const { selection } = commit;
    const continuous = lastSelection === selection;
    const members = new Map<K, Member<Sheet>>();
    const inputs = new Map<K, Input>();
    const next = new Map<K, Binding>();
    try {
      for (const [key, member] of commit.prepare()) {
        const prior = continuous ? history.get(key) : undefined;
        if (member.status === "clipped") {
          members.set(key, member);
          if (prior) next.set(key, prior);
          continue;
        }
        const {
          ink,
          lettering,
          originPx,
          sizePx,
          extent,
          triangles,
          source,
          generation,
          actionAt,
        } = member.sheet;
        members.set(key, {
          status: "fitted",
          sheet: { ink, lettering, originPx, sizePx, extent, triangles },
        });
        const previous = prior?.source === source ? prior : undefined;
        if (generation === null) {
          if (previous) next.set(key, previous);
          continue;
        }
        if (!Number.isSafeInteger(generation) || generation < 0)
          throw new MotionError("Expected a nonnegative action generation");
        if (previous && generation < previous.generation)
          throw new MotionError("Action generation went backwards");
        // [LAW:one-source-of-truth] Keep identity across ink changes only.
        // A new source or action generation ends every press on the old one.
        const binding =
          previous?.generation === generation
            ? previous
            : { source, generation };
        next.set(key, binding);
        inputs.set(key, { binding, actionAt });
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
    receiver.accept({
      revision,
      kind: continuous ? "refit" : "replace",
      members,
      inputs,
    });
  }

  // [LAW:one-source-of-truth] Acquire the layout before setup so rollback
  // owns its refs too. Only the final reading can admit initial material.
  let ready = false;
  const stop = commits.subscribe(() => {
    if (closed || !ready) return;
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
    install();
    ready = true;
    admit(commits.get());
  } catch (cause) {
    closed = true;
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
