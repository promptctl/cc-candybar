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
  display(next: T): void;
  post(): void;
}

// [LAW:single-enforcer] The same revision and deadline govern posted
// changes, immediate redraws and the transition to a live clock.
export function panelRefresh<T extends Sample>(panel: Panel<T>) {
  let changes = 0;
  let pending: Promise<void> | undefined;
  const owed = () => panel.displayed().at !== changes;
  const stale = () =>
    owed() || (!panel.phase().clock && panel.now() >= panel.displayed().until);

  function settle() {
    if (pending || !panel.phase().samples || !stale() || panel.closed()) return;
    pending = panel
      .sample(panel.displayed(), changes)
      .then((next) => {
        if (panel.closed() || !panel.phase().samples || next.at !== changes)
          next.view?.release();
        else panel.display(next);
      })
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
