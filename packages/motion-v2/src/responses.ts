import type { Scalar } from "./values.js";
import type { Edit } from "./declaration.js";
import type { Outcome } from "./outcome.js";
import type { AcceptedInputs, Sample, Subscription, Watch } from "./watch.js";

export interface Response {
  readonly outcome: Outcome<undefined> | undefined;
}
type Action<W extends symbol> = (draft: Edit<W>) => undefined;
type Progress<R> = [R] extends [Scalar]
  ? [progress?: Scalar]
  : [progress: Scalar];
export type Respond<W extends symbol, R = Scalar> = (
  action: Action<W>,
  ...progress: Progress<R>
) => Response;

export interface Control<W extends symbol, Stamp extends object> {
  <const T extends readonly [unknown, ...unknown[]], R>(
    inputs: AcceptedInputs<W, T>,
    measure: (...values: T) => R,
    notify: (sample: Sample<R> & Stamp, respond: Respond<W, R>) => void,
  ): Outcome<Subscription & { readonly controller: object }>;
}

interface Cause {
  readonly controller: object;
  readonly progress: Scalar;
  readonly prior: Cause | undefined;
}
interface Pending<W extends symbol> {
  cause: Cause;
  action: Action<W>;
  receipt: { outcome?: Outcome<undefined> };
}
// The public receipt never owns the writable completion slot.
function request<W extends symbol>(
  action: Action<W>,
  queue: Array<Pending<W>>,
  cause: Cause,
): Response {
  const item: Pending<W>["receipt"] = {};
  queue.push({ action, receipt: item, cause });
  return {
    get outcome() {
      return item.outcome;
    },
  };
}

function deliver<W extends symbol, R>(
  notify: (respond: Respond<W, R>) => void,
  submit: Respond<W, R> | undefined,
) {
  try {
    notify((action, ...progress) => {
      if (!submit) throw Error("response outside observation");
      return submit(action, ...progress);
    });
  } finally {
    submit = undefined;
  }
}

// Only an initial sample or a changed selection can request a response.
// Each delivery finishes before any of its requests is applied.
export function responses<W extends symbol>(
  submit: (controller: object, action: Action<W>) => Outcome<undefined>,
  revision: () => number,
  earlierInput: () => boolean,
) {
  let prior: Cause | undefined;
  let pending: Array<Pending<W>> = [];
  let remaining = 0;
  function drain() {
    if (prior || !pending.length || earlierInput()) return;
    try {
      while (pending.length) {
        const batch = pending;
        remaining = batch.length;
        pending = [];
        for (const { action, receipt, cause } of batch) {
          remaining--;
          prior = cause;
          try {
            receipt.outcome = submit(cause.controller, action);
          } catch (error) {
            receipt.outcome = {
              accepted: false,
              cause: "provider refused",
              error,
              target: cause.controller,
              revision: revision(),
            };
          }
        }
      }
    } finally {
      prior = undefined;
    }
  }
  function control<Stamp extends object>(
    watch: Watch<W, Stamp>,
  ): Control<W, Stamp> {
    return function <const T extends readonly [unknown, ...unknown[]], R>(
      inputs: AcceptedInputs<W, T>,
      measure: (...values: T) => R,
      notify: (sample: Sample<R> & Stamp, respond: Respond<W, R>) => void,
    ) {
      const controller = Object.freeze({});
      const subscription = watch(inputs, measure, (sample) => {
        let cycle: Outcome<undefined> | undefined;
        deliver<W, R>(
          (respond) => notify(sample, respond),
          (action, ...key) => {
            const progress = key.length ? key[0] : (sample.result as Scalar);
            // Only ancestors can form a cycle. Equal independent submissions
            // from this delivery must each enter their own edit boundary.
            for (let parent = prior; parent; parent = parent.prior) {
              if (
                parent.controller === controller &&
                Object.is(parent.progress, progress)
              ) {
                cycle = {
                  accepted: false,
                  cause: "repeated response",
                  target: controller,
                  revision: sample.revision,
                };
                return { outcome: cycle };
              }
            }
            return request(action, pending, { controller, progress, prior });
          },
        );
        if (cycle) throw cycle;
      });
      if (!subscription.accepted) return subscription;
      const result = Object.assign(subscription.result, { controller });
      drain();
      return { ...subscription, result };
    };
  }
  return {
    drain,
    control,
    get blocked() {
      return pending[0]?.cause.controller;
    },
    get waiting() {
      return remaining + pending.length;
    },
    get active() {
      return prior !== undefined;
    },
  };
}
