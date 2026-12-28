import type { Target, Provider, Rejection } from "./binding.js";

// [LAW:no-silent-failure] Even a thrown value without a string conversion
// must leave fault reporting and resource cleanup able to finish.
export function causeOf(error: unknown): string {
  try {
    if (typeof error === "object" && error && "message" in error) {
      const message = error.message;
      if (typeof message === "string") return message;
    }
    return String(error);
  } catch {
    return "provider threw an unreadable value";
  }
}

interface Acquired {
  readonly releases: Array<() => void>;
}

interface Request {
  readonly local: Target<symbol>;
  readonly member: Acquired & { readonly providers: readonly Provider[] };
}

// [LAW:effects-at-boundaries] Register each acquired use before preparing
// the next. A provider can refuse after acquiring only part of its resources.
export function prepare(requests: Iterable<Request>): Rejection | undefined {
  const acquired: Acquired[] = [];
  for (const { local, member } of requests) {
    acquired.push(member);
    for (const provider of member.providers) {
      let cause: string | void;
      try {
        cause = provider.prepare((end) => {
          member.releases.push(end);
        });
      } catch (error) {
        cause = causeOf(error);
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
