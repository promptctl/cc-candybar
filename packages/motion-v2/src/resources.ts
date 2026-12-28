import type { Local, Provider, Rejection } from "./binding.js";

interface Acquired {
  readonly releases: Array<() => void>;
}

interface Request {
  readonly local: Local;
  readonly providers: readonly Provider[];
  readonly member: Acquired;
}

// [LAW:effects-at-boundaries] Register each acquired use before preparing
// the next. A provider can refuse after acquiring only part of its resources.
export function prepare(requests: Iterable<Request>): Rejection | undefined {
  const acquired: Acquired[] = [];
  for (const { local, member, providers } of requests) {
    acquired.push(member);
    for (const provider of providers) {
      let cause: string | void;
      try {
        cause = provider.prepare((end) => {
          member.releases.push(end);
        });
      } catch (error) {
        cause = error instanceof Error ? error.message : String(error);
      }
      if (cause !== undefined) {
        return {
          releaseError: release(acquired),
          accepted: false,
          target: local,
          requirement: provider.name,
          cause,
        };
      }
    }
  }
  return undefined;
}

// [LAW:effects-at-boundaries] A teardown failure cannot strand other uses.
export function release(acquired: Acquired[]) {
  const failures: unknown[] = [];
  for (const member of acquired.reverse()) {
    for (const end of member.releases.reverse()) {
      try {
        end();
      } catch (error) {
        failures.push(error);
      }
    }
  }
  return failures.length
    ? new AggregateError(failures, "provider release failed")
    : undefined;
}
