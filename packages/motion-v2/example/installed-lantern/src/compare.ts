import { elapsed, type Fork } from "./parts.js";
import { createPress, type PressOptions, type PressScene } from "./study.js";

export interface PressComparison {
  readonly label: string;
  readonly frames: readonly PressScene[];
}

export function pressComparisons(fork: Fork): readonly PressComparison[] {
  const trials: ReadonlyArray<{ label: string; options: PressOptions }> = [
    {
      label: "Fast front · caught",
      options: { stock: "original", front: "fast" },
    },
    {
      label: "Slow front · missed",
      options: { stock: "original", front: "slow" },
    },
    {
      label: "Front retimed at 40 ms · missed",
      options: { stock: "original", front: "edited" },
    },
    {
      label: "Fast front · changed-input retry",
      options: { stock: "original", front: "fast", refuseFirstPickup: true },
    },
    {
      label: "Offset stock · fast front",
      options: { stock: "offset", front: "fast" },
    },
  ];
  return trials.map(({ label, options }) => {
    const study = createPress(fork, options);
    try {
      const first = study.elapse(elapsed(160));
      if (!first.accepted) {
        if (!options.refuseFirstPickup) throw Error(first.reason);
        const retry = study.retry();
        if (!retry.accepted) throw Error(retry.reason);
      }
      const last = study.elapse(elapsed(2000));
      if (!last.accepted) throw Error(last.reason);
      if (study.wake) throw Error("the comparison did not settle");
      return Object.freeze({ label, frames: Object.freeze(study.history()) });
    } finally {
      study.dispose();
    }
  });
}
