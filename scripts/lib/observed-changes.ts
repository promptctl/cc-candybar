import { EventEmitter, once } from "node:events";

// The producer records an observation, then wakes every interested reader.
// Each reader checks the retained observations before subscribing, so it also
// sees an answer recorded before it started waiting. [LAW:no-ambient-temporal-coupling]
export class ObservedChanges {
  private readonly changes = new EventEmitter();

  notify(): void {
    this.changes.emit("changed");
  }

  async until(reached: () => boolean, end: AbortSignal): Promise<void> {
    for (;;) {
      end.throwIfAborted();
      if (reached()) return;
      await once(this.changes, "changed", { signal: end });
    }
  }
}
