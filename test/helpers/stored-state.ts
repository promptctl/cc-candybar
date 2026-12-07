// A profile's stores as a test states them: each session's picks through
// their own parse, as a file's load and the wire make them.

import type { SessionId } from "../../src/daemon/foundations/session-id";
import type { HistoryState } from "../../src/renderer-interface/history-storage";
import {
  parseSessionPicks,
  type SessionPicks,
  type StoredState,
} from "../../src/renderer-interface/stored-state";

export function picksOf(picks: Readonly<Record<string, string>>): SessionPicks {
  const parsed = parseSessionPicks(picks);
  if (parsed.kind === "failed") throw new Error(`these picks ${parsed.reason}`);
  return parsed.value;
}

export const storedOf = ({
  sessions = {},
  history = {},
  configs = {},
}: {
  readonly configs?: Readonly<Record<SessionId, string>>;
  readonly sessions?: Readonly<
    Record<SessionId, Readonly<Record<string, string>>>
  >;
  readonly history?: HistoryState;
}): StoredState => ({
  sessions: Object.fromEntries(
    Object.entries(sessions).map(([session, picks]) => [
      session,
      picksOf(picks),
    ]),
  ),
  configs,
  history,
});
