import type { Checkout } from "../../proc/kernel.js";
import type { Timekeeper } from "../../time.js";
import { Limiter } from "../../utils/limiter.js";
import { ABSENT, failed, ok, type Outcome } from "../../utils/outcome.js";
import { coreStatus, type CoreStatus } from "../../segments/git.js";

export type ReadCheckout = (root: string) => Promise<Outcome<Checkout>>;

// [LAW:single-enforcer] A timeout stops delivery. The native operation still
// owns its slot and its checkout until it finishes. Leave workers available
// for transcript and filesystem reads on Node's shared pool.
export function nativeCheckout(
  read: (root: string) => Promise<Checkout>,
  machine: Pick<Timekeeper, "after">,
  bound: number,
  closing: AbortSignal,
): ReadCheckout {
  const workers = new Limiter(2);
  const busy = new Set<string>();
  return async (root) => {
    if (busy.has(root)) return failed("Git checkout still running", "read");
    busy.add(root);
    let expired = false;
    return new Promise((resolve) => {
      const cancel = machine.after("Git checkout deadline", bound, () => {
        expired = true;
        resolve(failed(`Git checkout timed out after ${bound} ms`, "read"));
      });
      workers
        .run(async () => {
          try {
            if (expired) return;
            if (closing.aborted)
              return resolve(failed("Git reader closed", "read"));
            resolve(ok(await read(root)));
          } finally {
            cancel();
            busy.delete(root);
          }
        })
        .catch((error) =>
          resolve(failed(`Git checkout: ${String(error)}`, "read")),
        );
    });
  };
}

export function nativeStatus(read: Checkout): CoreStatus {
  const {
    branch,
    oid,
    upstream,
    ahead,
    behind,
    staged,
    unstaged,
    conflicts,
    untracked,
  } = read;
  return coreStatus({
    branch,
    oid: oid === undefined ? ABSENT : ok(oid),
    upstream: upstream === undefined ? ABSENT : ok(upstream),
    aheadBehind:
      ahead === undefined || behind === undefined
        ? ABSENT
        : ok({ ahead, behind }),
    workingTree: { staged, unstaged, untracked, conflicts },
  });
}
