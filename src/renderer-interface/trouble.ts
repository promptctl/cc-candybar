// What a statusline frame met that went wrong, as its draw hands it to the
// host, which judges it against the session's last written event
// (src/daemon/stated-troubles.ts).
//
// [LAW:one-source-of-truth] The renderer says what its frame met and the host
// says whether it moved, so the shape both read lives in the zone both
// processes load.

import type { FailedAt } from "../utils/outcome.js";

// A source whose reading failed: the variable that names it, and how it
// failed, the phase and the reason, which is what a change in its failure is
// a change of. [LAW:one-source-of-truth] A failure is what it says, as its
// source's run is judged (src/var-system/sources.ts) and as its bar shows it:
// a reason that moves is a failure the bar shows moving. It moves only when
// its source reads again, so it is said once a read, never once a render.
export interface FailedSource {
  readonly name: string;
  readonly failedAt: FailedAt;
  readonly reason: string;
}

// [LAW:types-are-the-program] Every fault the frame's bar listed, spelled
// whole (`spelledFaults`), and every source whose reading failed, in the order
// the draw names them.
export interface Trouble {
  readonly faults: string;
  readonly failedSources: readonly FailedSource[];
}

// [LAW:single-enforcer] The sources whose failure moved from `prior` to
// `next`: each that started failing or fails another way, in `next`'s order,
// then each that stopped. With nothing to compare against, every source
// failing in `next` moved.
export function movedSources(
  next: readonly FailedSource[],
  prior: readonly FailedSource[] | undefined,
): readonly string[] {
  const before = new Map((prior ?? []).map((source) => [source.name, source]));
  const failing = new Set(next.map(({ name }) => name));
  return [
    ...next
      .filter(({ name, failedAt, reason }) => {
        const was = before.get(name);
        return (
          was === undefined ||
          was.failedAt !== failedAt ||
          was.reason !== reason
        );
      })
      .map(({ name }) => name),
    ...(prior ?? [])
      .filter(({ name }) => !failing.has(name))
      .map(({ name }) => name),
  ];
}
