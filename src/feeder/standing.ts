// [LAW:nothing-unseen] The failures a feeder meets from step to step, each
// under its own key: one is said when it starts or when what failed changes
// (its fact, whatever its line's detail), and its end is said, so a failure
// that clears and comes back is said again, and one that stands costs one
// line, not one a step.
export interface StandingFailures {
  failed(key: string, fact: string, line?: string): void;
  ok(key: string, cleared: string): void;
  // A key whose subject is gone, with nothing left to clear.
  forget(key: string): void;
}

export function standingFailures(
  log: (level: "info" | "warn", line: string) => void,
): StandingFailures {
  const current = new Map<string, string>();
  return {
    failed: (key, fact, line = fact) => {
      if (current.get(key) !== fact) log("warn", line);
      current.set(key, fact);
    },
    ok: (key, cleared) => {
      if (current.delete(key)) log("info", cleared);
    },
    forget: (key) => void current.delete(key),
  };
}
