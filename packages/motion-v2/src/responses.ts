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

interface Pending<W extends symbol> {
  action: Action<W>;
  receipt: { outcome?: Outcome<undefined> };
}
// The public receipt never owns the writable completion slot.
function request<W extends symbol>(
  action: Action<W>,
  queue: Array<Pending<W>>,
): Response {
  const item: Pending<W>["receipt"] = {};
  queue.push({ action, receipt: item });
  return {
    get outcome() {
      return item.outcome;
    },
  };
}

function deliver<W extends symbol>(
  notify: (respond: Respond<W>) => void,
  submit: Respond<W> | undefined,
) {
  try {
    notify((action) => {
      if (!submit) throw Error("response outside observation");
      return submit(action);
    });
  } finally {
    submit = undefined;
  }
}

// Only an initial sample or a changed selection can request a response.
// Each delivery finishes before any of its requests is applied.
export function responses<W extends symbol>(
  submit: (action: Action<W>) => Outcome<undefined>,
  revision: () => number,
) {
  let draining = false;
  let pending: Array<Pending<W>> = [];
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
        deliver<W>(
          (respond) => notify(sample, respond),
          (action) => request(action, pending),
        );
      });
      if (subscription.accepted) drain();
      return subscription;
    };
  }
  return { drain, control };
}
