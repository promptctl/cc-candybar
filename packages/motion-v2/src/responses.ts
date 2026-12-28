import type { Edit } from "./declaration.js";
import type { Outcome } from "./outcome.js";
import type { AcceptedInputs, Sample, Subscription, Watch } from "./watch.js";

export interface Response {
  readonly outcome: Outcome<undefined> | undefined;
}
type Action<W extends symbol> = (draft: Edit<W>) => undefined;
export type Respond<W extends symbol> = (action: Action<W>) => Response;

export interface Control<W extends symbol, Stamp extends object> {
  <const T extends readonly [unknown, ...unknown[]], R>(
    inputs: AcceptedInputs<W, T>,
    measure: (...values: T) => R,
    notify: (sample: Sample<R> & Stamp, respond: Respond<W>) => void,
  ): Outcome<Subscription>;
}

// Only an initial sample or a changed selection can request a response.
// Each delivery finishes before any of its requests is applied.
export function responses<W extends symbol>(
  submit: (action: Action<W>) => Outcome<undefined>,
  revision: () => number,
) {
  let draining = false;
  let pending: Array<{
    action: Action<W>;
    receipt: { outcome?: Outcome<undefined> };
  }> = [];
  function drain() {
    if (draining || !pending.length) return;
    draining = true;
    try {
      while (pending.length) {
        const batch = pending;
        pending = [];
        for (const { action, receipt } of batch) {
          try {
            receipt.outcome = submit(action);
          } catch (error) {
            receipt.outcome = {
              accepted: false,
              cause: "provider refused",
              error,
              target: action,
              revision: revision(),
            };
          }
        }
      }
    } finally {
      draining = false;
    }
  }
  function control<Stamp extends object>(
    watch: Watch<W, Stamp>,
  ): Control<W, Stamp> {
    return (inputs, measure, notify) => {
      const subscription = watch(inputs, measure, (sample) => {
        let active = true;
        try {
          notify(sample, (action) => {
            if (!active) throw Error("response outside observation");
            const receipt = { outcome: undefined };
            pending.push({ action, receipt });
            return receipt;
          });
        } finally {
          active = false;
        }
      });
      if (subscription.accepted) drain();
      return subscription;
    };
  }
  return { drain, control };
}
