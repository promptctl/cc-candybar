import { compareStructural, reaction } from "mobx";
import type { DaemonLogger } from "../utils/logger.js";
import type { SessionId } from "./foundations/session-id.js";

// [LAW:nothing-unseen] Logs each session's `subject` issue as it changes,
// from the issues `read` derives ("" for none): the reason at warn as it
// appears or changes, and `cleared` at info as it goes. Returns what stops it.
export function logIssueChanges(
  log: DaemonLogger,
  subject: string,
  read: () => ReadonlyMap<SessionId, string>,
  cleared: string,
): () => void {
  return reaction(
    read,
    (next, prior) => {
      for (const session of new Set([...prior.keys(), ...next.keys()])) {
        const reason = next.get(session) ?? "";
        if ((prior.get(session) ?? "") !== reason)
          log(
            reason ? "warn" : "info",
            `${subject} sid=${JSON.stringify(session)} ${reason || cleared}`,
          );
      }
    },
    { equals: compareStructural },
  );
}
