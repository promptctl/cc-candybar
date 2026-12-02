import { setTimeout as sleep } from "node:timers/promises";

import { DEBOUNCE_MS } from "../../src/daemon/cache/watchers";

export type Condition = () => boolean | Promise<boolean>;

// What was waited on, for the failure. A thunk is read only when the wait
// fails, so it can carry what the last probe saw.
export type What = string | (() => string);

// [LAW:one-source-of-truth] The tick is the watcher debounce: a probe that
// writes (the idempotent rewrite a watcher test repeats until delivery)
// lands one write per delivery window, not five.
const TICK_MS = DEBOUNCE_MS;

export const nameOf = (what: What): string =>
  typeof what === "string" ? what : what();

const limitOf = (budgetMs: number): string => `within ${budgetMs}ms`;

// [LAW:dataflow-not-control-flow] A synchronous probe answers synchronously
// and never enters a race. An asynchronous probe is raced against the
// bound so one that never answers (a connect to a bound socket nobody
// accepts) still ends the wait at its bound, but the outcome is read off
// what the probe wrote, not off which promise won: an answer that landed is
// honoured whichever settled first, and a probe still in flight at the bound
// is left behind. [LAW:no-silent-failure] exception: its late answer is
// unread; the caller's wait ends loudly by name.
// [LAW:one-source-of-truth] THE poll loop: both named waits below, the test-end
// wait, and the watch-liveness retry's rounds, are one loop, so no test
// file keeps a copy that answers false at its deadline. [LAW:types-are-the-program]
// Its bound is a signal, whether a budget's or a test's end.
export async function holdsWithin(
  reached: Condition,
  bound: AbortSignal,
): Promise<boolean> {
  if (bound.aborted) return false;
  let end!: () => void;
  const ended = new Promise<void>((resolve) => {
    end = resolve;
  });
  bound.addEventListener("abort", end, { once: true });
  try {
    for (;;) {
      const result = reached();
      const seen: { answer?: boolean; failure?: { error: unknown } } = {};
      if (typeof result === "boolean") seen.answer = result;
      else {
        const probe = result.then(
          (held) => {
            seen.answer = held;
          },
          (error) => {
            seen.failure = { error };
          },
        );
        await Promise.race([probe, ended]);
        if (seen.failure) throw seen.failure.error;
      }
      if (seen.answer) return true;
      if (bound.aborted) return false;
      // The tick ends at the bound too, so a stopped wait never probes again.
      await Promise.race([sleep(TICK_MS), ended]);
      if (bound.aborted) return false;
    }
  } finally {
    bound.removeEventListener("abort", end);
  }
}

// [LAW:single-enforcer] The one place a budget becomes a bound: a signal that
// one real sleep aborts, with a reason that names the limit. The sleep lives
// exactly as long as the wait it bounds: it holds the process open, so a script
// whose only work is a probe that never answers still ends at its budget, by
// name, and it is cancelled when the wait ends, so one that ends early leaves
// nothing behind. [LAW:no-ambient-temporal-coupling] The budget is one real
// sleep, never a deadline read off a clock. Jest's fake timers freeze Date,
// hrtime and performance, and sinon would fake node:timers/promises too were
// the clock installed on the real global; jest installs it on the sandbox's
// global, so the module keeps real time there, and a test that fakes the clock
// for the code it drives still gets a real deadline on what it waits for.
export async function holdsWithinBudget(
  reached: Condition,
  budgetMs: number,
): Promise<boolean> {
  return withBudget((end) => holdsWithin(reached, end), budgetMs);
}

export async function withBudget<T>(
  wait: (end: AbortSignal) => Promise<T>,
  budgetMs: number,
): Promise<T> {
  const budget = new AbortController();
  const waited = new AbortController();
  void sleep(budgetMs, undefined, { signal: waited.signal }).then(
    () => budget.abort(new Error(limitOf(budgetMs))),
    // Cancelled: the wait it bounds ended first.
    () => {},
  );
  try {
    return await wait(budget.signal);
  } finally {
    waited.abort();
  }
}

// A named condition, polled until it holds or loudly failed at its budget —
// never a sleep standing in for it, and never a silent give-up that leaves
// the next assertion to fail without the cause.
// [LAW:no-silent-failure] exception: a probe's throw after this wait failed by
// name goes unread; the failure is already loud and names what was waited on.
export async function until(
  reached: Condition,
  what: What,
  budgetMs: number,
): Promise<void> {
  if (await holdsWithinBudget(reached, budgetMs)) return;
  throw new Error(`${nameOf(what)} did not hold ${limitOf(budgetMs)}`);
}

// The complement: a named condition that must keep holding for the whole
// budget. "It never happened within the budget" is a real answer a test
// asserts (a blocked spawn stays blocked), so it has its own loud name
// rather than a false read out of `until`. [LAW:types-are-the-program] `holds`
// is synchronous because expiry is the pass here: an unanswered probe would
// pass without having answered.
export async function throughout(
  holds: () => boolean,
  what: What,
  budgetMs: number,
): Promise<void> {
  if (await holdsWithinBudget(() => !holds(), budgetMs))
    throw new Error(`${nameOf(what)} stopped holding ${limitOf(budgetMs)}`);
}
