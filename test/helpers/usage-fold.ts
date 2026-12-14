// The store's transcript totals for a session, as a request's refresh reads
// them.

import type { SessionUsageStore } from "../../src/daemon/cache/session-usage-store";
import type { SessionId } from "../../src/daemon/foundations/session-id";
import { claudeTranscript } from "./transcript-windows";

export function usageFold(
  store: SessionUsageStore,
  sessionId: SessionId,
  transcriptPath: string,
) {
  return store.refresh(sessionId, claudeTranscript(transcriptPath), "change").usage();
}
