import type { Outcome } from "./outcome";
import type { Monotonic, Task, Timekeeper } from "../time";

// [LAW:types-are-the-program] A period chosen by the last read's outcome: a
// failed read is retried on its own (usually shorter) period, so a transient
// outage is not pinned to the bar for the full ok-period. A source whose
// failures wait as long as its answers names one number twice.
export interface Every {
  readonly okMs: number;
  readonly failedMs: number;
}

export function periodOf(every: Every, outcome: Outcome<unknown>): number {
  return outcome.kind === "failed" ? every.failedMs : every.okMs;
}

// Exponential backoff: after `failures` reads in a row that failed, the next
// waits `failedMs` doubled once per failure past the first, up to
// `ceilingMs`; a read that did not fail (`failures` zero) waits `okMs`.
export function backedOffMs(
  every: Every,
  failures: number,
  ceilingMs: number,
): number {
  return failures === 0
    ? every.okMs
    : Math.min(every.failedMs * 2 ** (failures - 1), ceilingMs);
}

// [LAW:single-enforcer] The one clock an owner refreshes a shared entry on
// (brandon-unfiled-3248.8ro6, step 1). A read never decides whether its value
// is fresh; the owner's period re-reads the entry in the background, and a
// read takes whatever value is stored.
//
// [LAW:no-ambient-temporal-coupling] A period runs only while something references
// its entry, so an entry nobody draws costs no spawn. It measures from the
// last read that LANDED, whatever started that read — a watch, a first read,
// a tick — so a referenced entry is never read more often than its period, and one
// whose reference returns after a gap resumes where it left off: at once when its
// last read is older than its period, else when the rest of the period is up.
// An entry never read schedules nothing: its first read is the reader's.
//
// [LAW:types-are-the-program] Disposed is a state of its own, the last one:
// the owner dropped the entry, and a reference or a landing that reaches it after
// (a home releasing its reference during teardown) schedules nothing.
export class Period {
  private stop: (() => void) | null = null;
  private state: "released" | "referenced" | "disposed" = "released";
  private last: { readonly at: number; readonly periodMs: number } | null =
    null;

  constructor(
    // [LAW:nothing-unseen] The tick's name, with its subject, as a person
    // reads it if the tick throws. [LAW:one-source-of-truth] The owner starts
    // the same read off the period under this name too.
    readonly task: string,
    // Starts a read, and returns it to the clock, which reports its throw.
    // The owner calls `landed` when that read (or any other) lands, which is
    // what schedules the next tick.
    private readonly tick: Task,
    // [LAW:effects-at-boundaries] The clock the period is measured and armed
    // on: the owner's, so a test holds it.
    private readonly clock: Pick<Timekeeper, "monotonic" | "after">,
  ) {}

  // A read landed at the monotonic reading `at` (now, unless the owner is resuming an answer it
  // kept from earlier). `periodMs` is chosen by the caller from the read's
  // outcome (a failed PR lookup is retried sooner than a found one).
  landed(periodMs: number, at: Monotonic = this.clock.monotonic()): void {
    this.last = { at, periodMs };
    this.schedule();
  }

  setReferenced(referenced: boolean): void {
    if (this.state === "disposed") return;
    const next = referenced ? "referenced" : "released";
    if (next === this.state) return;
    this.state = next;
    this.schedule();
  }

  dispose(): void {
    this.state = "disposed";
    this.cancel();
  }

  private schedule(): void {
    this.cancel();
    if (this.state !== "referenced" || this.last === null) return;
    const wait = Math.max(
      0,
      this.last.at + this.last.periodMs - this.clock.monotonic(),
    );
    this.stop = this.clock.after(
      this.task,
      wait,
      () => {
        this.stop = null;
        return this.tick();
      },
      { unref: true },
    );
  }

  private cancel(): void {
    this.stop?.();
    this.stop = null;
  }
}
