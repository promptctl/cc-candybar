// A session's stored state as a test states it: its picks through their own
// parse, as a file's read and the wire make them.

import type { SessionId } from "../../src/daemon/foundations/session-id";
import type { SessionHistory } from "../../src/renderer-interface/history-storage";
import {
  parseSessionPicks,
  type HandedSession,
  type SessionPicks,
  type StoredSession,
} from "../../src/renderer-interface/stored-state";

export function picksOf(picks: Readonly<Record<string, string>>): SessionPicks {
  const parsed = parseSessionPicks(picks);
  if (parsed.kind === "failed") throw new Error(`these picks ${parsed.reason}`);
  return parsed.value;
}

export interface StatedSession {
  readonly picks?: Readonly<Record<string, string>>;
  readonly config?: string;
  readonly history?: SessionHistory;
}

export const storedOf = ({
  picks,
  config,
  history,
}: StatedSession = {}): StoredSession => ({
  picks: picks === undefined ? null : picksOf(picks),
  config: config ?? null,
  history: history ?? null,
});

// A session handed to a renderer with an input, as the host's slot hands it.
export const handedOf = (
  session: SessionId,
  stated: StatedSession = {},
): HandedSession => ({ session, stored: storedOf(stated) });
