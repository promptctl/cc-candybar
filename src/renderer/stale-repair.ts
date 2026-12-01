// [LAW:effects-at-boundaries] A stale pick's repair as the viewer draws it:
// the fold's words (src/config/stale-picks.ts) and the click they carry. A
// release names its pick by the spelling the link was drawn over. "Pick
// another" is one batch of session writes: it closes the viewer, so the bar
// and its menu are drawn again, and opens the way to the setting's control.
// The batch's own words are its first write's, the viewer's close, so the
// click says what it is for.

import { releasePickEffect, VERB_SET_STATE } from "../click/wire.js";
import { DIAGNOSTICS_CLOSED, DIAGNOSTICS_VIEWING } from "../config/door.js";
import type { StalePick } from "../config/stale-picks.js";
import type { SessionId } from "../daemon/foundations/session-id.js";
import { diagnosticSpan, type DiagnosticSpan } from "../render/diagnostics.js";
import { actionTarget, type DrawnAction } from "../render/drawn-link.js";

// A stale pick beside the click that repairs it.
export interface StaleOffer {
  readonly pick: StalePick;
  readonly repair: DiagnosticSpan;
}

function repairClick(
  sessionId: SessionId,
  { row, held, repair }: StalePick,
): DrawnAction {
  switch (repair.kind) {
    case "release":
      return actionTarget([
        releasePickEffect(sessionId, { key: row.key, held }),
      ]);
    case "pick-another":
      return actionTarget(
        [
          {
            verb: VERB_SET_STATE,
            args: [
              sessionId,
              DIAGNOSTICS_VIEWING,
              DIAGNOSTICS_CLOSED,
              ...repair.opens.flatMap((write) => [write.key, write.value]),
            ],
          },
        ],
        `pick another ${row.name}`,
      );
  }
}

export function staleOffer(sessionId: SessionId, pick: StalePick): StaleOffer {
  return {
    pick,
    repair: diagnosticSpan(
      `[${pick.repair.label}]`,
      repairClick(sessionId, pick),
    ),
  };
}
