// What a statusline frame met that went wrong, as its draw hands it to the
// host, which writes the render's event.
//
// [LAW:one-source-of-truth] The renderer says what its frame met and the host
// says whether it moved since the session's last event, so the comparison
// lives here, in the zone both processes load.

import type { FailedAt } from "../utils/outcome.js";

// A source whose reading failed: the variable that names it, and how it
// failed, the phase and the reason, which is what a change in its failure is
// a change of.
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
