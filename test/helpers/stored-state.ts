// A session's stored state as a test states it: its picks through their own
// parse, as a file's read and the wire make them.

import type { SessionId } from "../../src/daemon/foundations/session-id";
import type { SessionState } from "../../src/renderer/session-state";
import type { SessionHistory } from "../../src/renderer-interface/history-storage";
import type { StoredNavigation } from "../../src/renderer-interface/navigation-storage";
import type { StoredEdit } from "../../src/renderer-interface/edit-storage";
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
  readonly navigation?: StoredNavigation;
  readonly edit?: StoredEdit;
}

export const storedOf = ({
  picks,
  config,
  history,
  navigation,
  edit,
}: StatedSession = {}): StoredSession => ({
  picks: picks === undefined ? null : picksOf(picks),
  config: config ?? null,
  history: history ?? null,
  navigation: navigation ?? null,
  edit: edit ?? null,
});

// A session handed to a renderer with an input, as the host's slot hands it.
export const handedOf = (
  session: SessionId,
  stated: StatedSession = {},
): HandedSession => ({ session, stored: storedOf(stated) });

// A session handed to `store` as the host's slot hands one with the first
// input naming it, from files that hold nothing: once, since a hand-off
// replaces what the store holds. A store holds a session from its hand-off
// on, and only a held session has a revision.
export function handedIn(store: SessionState, session: SessionId): void {
  if (store.revision(session) === 0) store.take(session, null, null);
}
