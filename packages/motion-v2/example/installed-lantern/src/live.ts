import type { Elapsed } from "@promptctl/candymotion";
import type { PressScene, PressStudy } from "./study.js";

interface PressHost {
  now(): number;
  schedule(delay: number, run: () => void): () => void;
}

type Playback =
  | { readonly kind: "paused" | "running" }
  | {
      readonly kind: "refused";
      readonly reason: string;
      readonly resume: boolean;
    };

export interface PressStatus {
  readonly playback: Playback;
  readonly rate: number;
  readonly hasWake: boolean;
  readonly backlog: number;
}

function hostTime(value: number): Elapsed {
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

export function livePress(study: PressStudy, host: PressHost) {
  let latest = study.read();
  let playback: Playback = { kind: "paused" };
  let anchor = host.now();
  let cancelTimer: (() => void) | undefined;

  const status = (): PressStatus => ({
    playback,
    rate: study.rate,
    hasWake: study.wake !== undefined,
    backlog: latest.backlog,
  });
  const scenes = observers(() => latest);
  const transport = observers(status);

  function cancel() {
    cancelTimer?.();
    cancelTimer = undefined;
  }

  function schedule() {
    cancel();
    const wake = study.wake;
    if (playback.kind !== "running" || !wake) return;
    const due = anchor + wake.delay.value;
    cancelTimer = host.schedule(Math.max(0, due - host.now()), () => {
      cancelTimer = undefined;
      account();
      schedule();
      publish();
    });
  }

  function publish() {
    const scene = study.read();
    const changed =
      latest.revision !== scene.revision || latest.tick !== scene.tick;
    latest = scene;
    if (changed) scenes.publish(scene);
    transport.publish(status());
  }

  function accept(result: ReturnType<PressStudy["elapse"]>) {
    if (result.accepted) return true;
    playback = {
      kind: "refused",
      reason: result.reason ?? "The interval was refused.",
      resume:
        playback.kind === "running" ||
        (playback.kind === "refused" && playback.resume),
    };
    return false;
  }

  // Charge running time on the old rate and inputs before mutating either.
  // With no physical wake, anchor still marks the last accounted host time.
  function account() {
    const now = host.now();
    const elapsed = now - anchor;
    anchor = now;
    return (
      playback.kind !== "running" || accept(study.elapse(hostTime(elapsed)))
    );
  }

  function update(edit: () => void) {
    cancel();
    edit();
    schedule();
    publish();
  }

  return {
    observe: scenes.subscribe,
    onStatus: transport.subscribe,
    read: () => latest,
    play() {
      if (playback.kind !== "paused") return;
      update(() => {
        anchor = host.now();
        playback = { kind: "running" };
      });
    },
    pause() {
      if (playback.kind !== "running") return;
      update(() => {
        if (account()) playback = { kind: "paused" };
      });
    },
    nextEvent() {
      const wake = study.wake;
      if (playback.kind !== "paused" || !wake) return;
      update(() => {
        accept(study.elapse(wake.delay));
      });
    },
    setRate(rate: number) {
      if (playback.kind === "refused") return;
      update(() => {
        if (account()) accept(study.setRate(rate));
      });
    },
    retry() {
      if (playback.kind !== "refused") return;
      const resume = playback.resume;
      update(() => {
        if (!accept(study.retry())) return;
        anchor = host.now();
        playback = { kind: resume ? "running" : "paused" };
      });
    },
    strike() {
      if (playback.kind === "refused") return;
      update(() => {
        if (account()) accept(study.strike());
      });
    },
    dispose() {
      cancel();
      scenes.clear();
      transport.clear();
      study.dispose();
    },
  };
}
