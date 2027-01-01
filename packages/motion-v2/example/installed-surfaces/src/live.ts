import type { Elapsed } from "@promptctl/candymotion";
import type { FoundryBoard, FoundryScene } from "./board.js";

export interface FoundryHost {
  now(): number;
  schedule(delay: number, run: () => void): () => void;
}

function hostMs(value: number): Elapsed {
  return { unit: "host ms", value };
}

function observers<T>(get: () => T) {
  const listeners = new Set<(value: T) => void>();
  function deliver(take: (value: T) => void, value: T) {
    try {
      take(value);
    } catch {
      listeners.delete(take);
    }
  }
  return {
    subscribe(take: (value: T) => void) {
      listeners.add(take);
      deliver(take, get());
      return () => {
        listeners.delete(take);
      };
    },
    publish(value: T) {
      for (const take of [...listeners]) {
        if (listeners.has(take)) deliver(take, value);
      }
    },
    clear() {
      listeners.clear();
    },
  };
}

/**
 * Wall-clock transport for a live Signal Foundry board.
 * Owns at most one pending host wake timer derived from world.time.wake.
 */
export function liveFoundry(board: FoundryBoard, host: FoundryHost) {
  let latest = board.read();
  let running = false;
  let anchor = host.now();
  let cancelTimer: (() => void) | undefined;

  const scenes = observers(() => latest);

  function cancel() {
    cancelTimer?.();
    cancelTimer = undefined;
  }

  function publish() {
    const next = board.read();
    latest = next;
    scenes.publish(next);
  }

  function account() {
    if (!running) return;
    const now = host.now();
    const elapsed = Math.max(0, now - anchor);
    anchor = now;
    if (elapsed > 0) {
      // Bound intervals per callback so a backgrounded tab cannot freeze the UI.
      board.elapse(hostMs(elapsed), 10);
    }
  }

  function schedule() {
    cancel();
    if (!running) return;
    const wake = board.wake;
    if (!wake) return;
    // Pace to the next physical wake deadline (minimum 16 ms for live presentation cadence).
    const delay = Math.max(16, wake.delay.value);
    cancelTimer = host.schedule(delay, () => {
      cancelTimer = undefined;
      account();
      publish();
      schedule();
    });
  }

  function sync(action: () => void) {
    cancel();
    account();
    action();
    publish();
    schedule();
  }

  return {
    board,
    observe: scenes.subscribe,
    read: (): FoundryScene => latest,
    get running() {
      return running;
    },
    start() {
      if (running) return;
      running = true;
      anchor = host.now();
      publish();
      schedule();
    },
    pause() {
      if (!running) return;
      cancel();
      account();
      running = false;
      publish();
    },
    sync,
    setRate(rate: number) {
      sync(() => {
        board.setRate(rate);
      });
    },
    dispose() {
      cancel();
      running = false;
      scenes.clear();
      board.dispose();
    },
  };
}
