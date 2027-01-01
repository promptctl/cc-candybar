// The renderer can answer while a newer change, a freeze or a close is
// pending. Only the current sample belongs to this document.
interface Sample {
  readonly at: number;
  readonly until: number;
  readonly view?: { release(): void };
}

interface Panel<T extends Sample> {
  now(): number;
  phase(): { samples: boolean; clock: boolean };
  closed(): boolean;
  displayed(): T;
  sample(previous: T, at: number): Promise<T>;
  beforeFrame?(
    draw: () => boolean,
    discard: () => void,
  ): (() => void) | undefined;
  display(next: T): void;
  post(): void;
}

// [LAW:single-enforcer] The same revision and deadline govern posted
// changes, immediate redraws and the transition to a live clock.
export function panelRefresh<T extends Sample>(panel: Panel<T>) {
  let changes = 0;
  let pending: Promise<void> | undefined;
  let cancelFrame: (() => void) | undefined;
  const owed = () => panel.displayed().at !== changes;
  const stale = () =>
    owed() || (!panel.phase().clock && panel.now() >= panel.displayed().until);

  function present(next: T) {
    const valid = () =>
      !panel.closed() && panel.phase().samples && next.at === changes;
    function draw() {
      if (!valid()) {
        next.view?.release();
        return false;
      }
      panel.display(next);
      return true;
    }
    // Keep the displayed view and its hit map live until Motion can
    // install the replacement and draw it in the same display turn.
    if (!valid() || !panel.phase().clock || !panel.beforeFrame) {
      draw();
      return;
    }
    const done = Promise.withResolvers<void>();
    function discard() {
      cancelFrame = undefined;
      next.view?.release();
      done.resolve();
    }
    const stop = panel.beforeFrame(() => {
      cancelFrame = undefined;
      try {
        const installed = draw();
        done.resolve();
        return installed;
      } catch (error) {
        done.reject(error);
        throw error;
      }
    }, discard);
    if (!stop) {
      draw();
      return;
    }
    cancelFrame = () => {
      stop();
      discard();
    };
    return done.promise;
  }

  function settle() {
    if (panel.closed() || !panel.phase().clock) cancelFrame?.();
    if (pending || !panel.phase().samples || !stale() || panel.closed()) return;
    pending = panel
      .sample(panel.displayed(), changes)
      .then(present)
      .finally(() => {
        pending = undefined;
        if (owed()) settle();
      });
  }

  // [LAW:no-ambient-temporal-coupling] Renew an expired hold once on
  // return. Wait through replacements owed to changed inputs, but a hold
  // shorter than its own delivery must still reach the live clock.
  async function current() {
    settle();
    while (pending) await pending;
  }

  return {
    owed,
    settle,
    current,
    changed() {
      changes++;
    },
    owe() {
      const queued = owed();
      changes++;
      if (panel.phase().samples && !queued) panel.post();
    },
    ready(show: () => void): void | Promise<void> {
      if (panel.phase().samples && stale()) return current().then(show);
      show();
    },
  };
}
