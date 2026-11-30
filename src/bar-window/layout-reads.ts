import type { Timekeeper } from "../time.js";
import { backedOffMs, type Every } from "../utils/period.js";

// A failed read is read again after a delay that doubles with each failure in
// a row, so a tmux too busy to answer is not asked again every few seconds by
// every follower on it.
const RETRY: Every = { okMs: 0, failedMs: 5000 };
const RETRY_MAX_MS = 60_000;

// [LAW:single-enforcer] The one scheduler of a follower's layout reads. A wake
// during a read folds into one more read after it. A failed read is read again
// after a delay, because the host wakes a follower only when what it compares
// moves, so a failure left to wait for a wake could wait forever.
export class LayoutReads {
  private pending = false;
  private running: Promise<void> | undefined;
  private cancelRetry: (() => void) | undefined;
  private failedInRow = 0;

  constructor(
    private readonly clock: Pick<Timekeeper, "after">,
    private readonly follower: {
      // One read and what follows from it.
      readonly read: () => Promise<void>;
      // What a failed read leaves in place until a read succeeds.
      readonly failed: (error: unknown) => void;
      // Whether a read may run now.
      readonly open: () => boolean;
    },
  ) {}

  wake(): void {
    this.pending = true;
    if (this.running || !this.follower.open()) return;
    this.cancelRetry?.();
    this.cancelRetry = undefined;
    this.running = (async () => {
      while (this.pending && this.follower.open()) {
        this.pending = false;
        try {
          await this.follower.read();
          this.failedInRow = 0;
        } catch (error) {
          this.failedInRow += 1;
          this.follower.failed(error);
        }
      }
      if (this.failedInRow > 0 && this.follower.open())
        this.cancelRetry = this.clock.after(
          "window layout retry",
          backedOffMs(RETRY, this.failedInRow, RETRY_MAX_MS),
          () => this.wake(),
          { unref: true },
        );
    })().finally(() => {
      this.running = undefined;
      if (this.pending && this.follower.open()) this.wake();
    });
  }

  // Resolves once no read is in flight.
  async settled(): Promise<void> {
    await this.running;
  }

  close(): void {
    this.cancelRetry?.();
  }
}
