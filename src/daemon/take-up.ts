// [LAW:one-way-deps] Below both the reply to a render and the sighting of a
// launch's birth, which take a request up the same way.
import type { RequestId } from "../renderer-interface/interface.js";
import { eventLine } from "../utils/logfmt.js";
import type { DaemonParts } from "./daemon-parts.js";
import type { VerifiedRender } from "./render-checkpoint.js";
import { type Arrival, continuityFacts } from "./session-continuity.js";

// [LAW:one-source-of-truth] The one way a request past the checkpoint
// becomes the session's data, whether a render's or a launch's birth: a
// followed session's next frame is drawn from it, brought forward as its view
// takes it up; a session the book holds nothing of is new to the host, said
// once, and may continue the one its process showed; and the book keeps what
// the newest request says, never one that arrived behind it.
export function takeUp(
  parts: DaemonParts,
  checked: VerifiedRender,
  order: RequestId,
): Arrival {
  const session = checked.req.sighting.sessionId;
  // Preserve this process even when another process's newer report already
  // owns the shared conversation data.
  parts.processRequests.note(
    checked.req,
    order,
    !!parts.collector.pendingPlacement(session),
  );
  parts.frameFeeds.note(session, checked.req, order);
  parts.claudeSocketLink.place(checked.registration.reported);
  // [LAW:no-ambient-temporal-coupling] Recording the request erases the
  // distinction between its arrival and the next report.
  const arrival = parts.continuity.observe(
    session,
    checked.processRecord,
    !parts.sessionBook.holds(session),
  );
  // [LAW:nothing-unseen] A plain render may write no event. This line
  // distinguishes a /clear that copied nothing from one the host never tied.
  if (arrival.kind !== "known") {
    const facts = Object.entries(continuityFacts(arrival));
    // The first context needs the copy, including picks and history still
    // pending in the stores a renderer handoff reads ahead of the files.
    if (arrival.kind === "continues") {
      const continued = parts.continueSession(arrival.session, session);
      facts.push(["continued", continued]);
    }
    parts.log("info", eventLine("session new", [["sid", session], ...facts]));
  }
  if (parts.frameFeeds.latest(session) === checked.req)
    parts.sessionBook.record(checked);
  return arrival;
}
