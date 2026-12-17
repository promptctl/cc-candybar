// A launch past the connection's checkpoint: the launch the host holds while
// its launcher's connection stands, and the session its agent is born as,
// sighted from the launch alone before the agent reports.

import type { LaunchRequest } from "./foundations/protocol.js";
import type { RequestId } from "../renderer-interface/interface.js";
import { eventLine } from "../utils/logfmt.js";
import type { DaemonParts } from "./daemon-parts.js";
import {
  checkLaunchRequest,
  type VerifiedRender,
} from "./render-checkpoint.js";
import { takeUp } from "./take-up.js";
import { contextTurn, requestedTurn } from "./statusline-answer.js";

// [LAW:types-are-the-program] What a launch comes to: held, with what the
// close of its connection does, or refused with why.
export type HandledLaunch =
  | { readonly kind: "launch"; readonly release: () => void }
  | { readonly kind: "refused"; readonly problem: string };

export async function launched(
  parts: DaemonParts,
  req: LaunchRequest,
  order: RequestId,
): Promise<HandledLaunch> {
  const checked = checkLaunchRequest(req, { accountHome: parts.accountHome });
  if (!checked.ok)
    return { kind: "refused", problem: checked.problems.join("; ") };
  // [LAW:no-ambient-temporal-coupling] Held before its birth is sighted, so
  // the sighting's pane claim is the launch's.
  const release = await parts.launches.hold(checked.launch);
  // [LAW:single-enforcer] The launch stands, and its launcher is told so, on
  // the hold alone. Sighting its birth is the host's own work after it: a
  // birth that fails is said in the log as a detached task's throw is, and
  // never refuses the launch, since the agent's first report runs the same
  // steps and shows on its bar what they met.
  const { birth } = checked;
  if (birth !== null)
    parts.clock.detach(`launch birth ${birth.req.sighting.sessionId}`, () =>
      sight(parts, birth, checked.launch.launchId, order),
    );
  return { kind: "launch", release };
}

// A birth is sighted as a render's request is, past its draw: the renderer
// it routes to, the session's data from now on (takeUp), its context turn,
// and its pane, which the request's lanes open as any session's.
async function sight(
  parts: DaemonParts,
  birth: VerifiedRender,
  launchId: string,
  order: RequestId,
): Promise<void> {
  const { req } = birth;
  const session = req.sighting.sessionId;
  const facts = [
    ["sid", session],
    ["agent", req.sighting.agent],
    ["pid", String(req.sighting.pid)],
  ] as const;
  // [LAW:nothing-unseen] The agent's own report says more than its birth: a
  // session this launch's agent already reported keeps that report, and the
  // line says the birth came behind it rather than never.
  if (parts.frameFeeds.latest(session)?.hints.launchId === launchId) {
    parts.log(
      "info",
      eventLine("session launched", [...facts, ["birth", "behind report"]]),
    );
    return;
  }
  // As a render's request: its renderer is chosen before the request becomes
  // the session's data, so one that cannot be chosen leaves nothing behind.
  const renderer = parts.rendererFor(req, birth.registration.execution, order);
  const arrival = takeUp(parts, birth, order);
  parts.log("info", eventLine("session launched", facts));
  const releaseSession = requestedTurn(
    parts.collector,
    req,
    parts.sessionBook.environmentOf(session),
  );
  try {
    const { configured } = await contextTurn(
      renderer,
      parts.collector,
      parts.closing,
      req,
      arrival,
      parts.selectedAfterContext,
    );
    // [LAW:no-silent-failure] Nobody waits on a birth's turn: a failed one is
    // said in the log, and the agent's first report runs its own.
    if (configured.kind === "threw")
      parts.log(
        "warn",
        eventLine("session launched", [
          ["sid", session],
          ["context", configured.failure.message],
        ]),
      );
  } finally {
    releaseSession();
  }
}
