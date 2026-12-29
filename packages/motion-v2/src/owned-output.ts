import type { Prepared } from "./access.js";

// A solver offers its immutable reading with the one action that installs
// its private state. Reading an earlier frame never permits writing it back.
export function ownedOutput<T extends object>(read: () => T) {
  let proposal: Prepared<T> | undefined;
  return {
    read,
    retain() {
      const frame = read();
      return () => frame;
    },
    stage(frame: T, publish: () => undefined) {
      proposal = { read: () => frame, publish };
      return frame;
    },
    prepare(frame: T) {
      const next = proposal;
      if (!next || next.read() !== frame)
        throw Error("expected the owner's proposed frame");
      proposal = undefined;
      return next;
    },
  };
}
