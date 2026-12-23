import type { Timekeeper } from "../time.js";
import type { WindowChannel } from "./webkit-channel.js";

type Helper = Pick<WindowChannel, "panels" | "ended">;

// The window helpers one engine has opened, one per generation, and when the
// engine's window is clear.
// [LAW:one-source-of-truth] Each helper draws its own panels, and one being
// suspended can still be closing as the next generation starts, so no single
// helper speaks for the engine's window: it is clear once every helper asked
// to show nothing has said so.
export class WindowHelpers {
  // [LAW:no-ambient-temporal-coupling] Each helper is known by a key that
  // exists before it opens: a helper that fails as it opens says its window
  // is clear before it has been handed back.
  private readonly open = new Map<object, Helper>();
  // Asked to show nothing, and not yet clear.
  private waiting = new Set<object>();

  constructor(
    private readonly cleared: () => void,
    private readonly clock: Pick<Timekeeper, "detach">,
  ) {}

  // Opens a helper that reports its window clear through the callback it is
  // handed, and holds it until it ends.
  add<H extends Helper>(open: (cleared: () => void) => H): H {
    const key = {};
    const helper = open(() => this.clear(key));
    this.open.set(key, helper);
    this.clock.detach("window helper ends", async () => {
      await helper.ended;
      this.open.delete(key);
      // A helper that has ended draws nothing, whatever it said before.
      this.clear(key);
    });
    return helper;
  }

  panels(sessions: readonly string[]): void {
    this.waiting = new Set(sessions.length === 0 ? this.open.keys() : []);
    for (const helper of this.open.values()) helper.panels(sessions);
    // An engine with no helper has no window to clear.
    if (sessions.length === 0 && this.open.size === 0) this.cleared();
  }

  private clear(key: object): void {
    if (this.waiting.delete(key) && this.waiting.size === 0) this.cleared();
  }
}
