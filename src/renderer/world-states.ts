// The live sessions the host handed in. A context admits both the request
// and its document. A later world update can replace only a live document.

import { compareStructural, observable, runInAction } from "mobx";
import {
  heardContextOf,
  type CheckedRenderRequest,
  type SessionContext,
  type ViewFacts,
} from "../renderer-interface/request-context.js";
import type { SessionId } from "../daemon/foundations/session-id.js";
import type { WorldState } from "../facts/world-state.js";
import { sectionsOfSighting } from "../daemon/foundations/session-sighting.js";
import type { Frame } from "../render/frame.js";
import type { Readings } from "../utils/instant.js";
import type { DaemonLogger } from "../utils/logger.js";
import { textHash } from "../utils/seed.js";
import {
  drawStartup,
  type Startup,
  type StartupChange,
  type StartupEvent,
  type StartupView,
} from "./juiced-startup.js";

// [LAW:parse-dont-validate] A request as this renderer took it: as the host
// passed it on, and the sections its sighting carries, rebuilt here once
// (sectionsOfSighting), so what the bar reads of a session's facts is the
// sighting's alone.
export type TakenRequest = CheckedRenderRequest & Pick<ViewFacts, "sections">;
export const takenRequestOf = (
  context: CheckedRenderRequest,
): TakenRequest => ({
  ...context,
  sections: sectionsOfSighting(context.sighting),
});

// [LAW:one-source-of-truth] A session's context and document have one
// lifetime. The context is kept as the host handed it in, which is what a
// repeat of it is told by and what a session's context names.
interface LiveSession {
  readonly context: CheckedRenderRequest;
  readonly request: TakenRequest;
  readonly document: WorldState;
  // [LAW:no-ambient-temporal-coupling] The admission survives config and
  // document changes to this live session. Playback is not a read dependency.
  readonly startup?: { state: Startup };
}

export class WorldStates {
  private readonly live = observable.map<SessionId, LiveSession>(undefined, {
    deep: false,
  });

  constructor(private readonly log: DaemonLogger) {}

  open(
    context: CheckedRenderRequest,
    document: WorldState,
    admitStartup?: true,
  ): void {
    const session = context.sighting.sessionId;
    if (document.session !== session)
      throw new Error(
        `world state for session ${JSON.stringify(document.session)} arrived with context for ${JSON.stringify(session)}`,
      );
    const held = this.live.get(session);
    const next = nextDocument(document, held?.document);
    const startup =
      held?.startup ??
      (admitStartup
        ? { state: { kind: "ready" as const, seed: textHash(session) } }
        : undefined);
    if (
      held?.context === context &&
      held.document === next &&
      held.startup === startup
    )
      return;
    const request =
      held?.context === context ? held.request : takenRequestOf(context);
    runInAction(() =>
      this.live.set(session, { context, request, document: next, startup }),
    );
    if (startup !== held?.startup) this.startupEvent(session, "admitted");
  }

  sampleStartup(
    session: SessionId,
    frame: Frame,
    view: StartupView,
    readings: Readings,
  ): { frame: Frame; change?: StartupChange } {
    const startup = this.require(session).startup;
    return startup
      ? drawStartup(startup.state, frame, view, readings)
      : { frame };
  }

  // [LAW:effects-at-boundaries] A receipt can advance only the admission
  // it sampled. Two draws may have seen the same ready state before delivery.
  acceptStartup(session: SessionId, { from, next, event }: StartupChange): void {
    const startup = this.live.get(session)?.startup;
    if (startup?.state !== from) return;
    startup.state = next;
    this.startupEvent(session, event);
  }

  private startupEvent(
    session: SessionId,
    event: StartupEvent | "admitted",
  ): void {
    this.log("info", `juiced startup sid=${JSON.stringify(session)} ${event}`);
  }

  // [LAW:no-ambient-temporal-coupling] Only context can admit a session.
  // A world update that arrives after retirement cannot bring it back.
  take(document: WorldState): boolean {
    const held = this.live.get(document.session);
    if (held === undefined) return false;
    const next = nextDocument(document, held.document);
    if (next !== held.document)
      runInAction(() =>
        this.live.set(document.session, { ...held, document: next }),
      );
    return true;
  }

  of(session: SessionId): WorldState {
    return this.require(session).document;
  }

  requestOf(session: SessionId): TakenRequest {
    return this.require(session).request;
  }

  sessions(): readonly SessionId[] {
    return [...this.live.keys()];
  }

  contextOf(session: SessionId): SessionContext | null {
    const held = this.live.get(session);
    return held === undefined ? null : heardContextOf(held.context);
  }

  drop(session: SessionId): void {
    runInAction(() => this.live.delete(session));
  }

  // [LAW:no-silent-failure] The host admits a session before asking for its
  // first draw. A request outside that lifetime reports what went wrong.
  private require(session: SessionId): LiveSession {
    const held = this.live.get(session);
    if (held === undefined)
      throw new Error(
        `no world state for session ${JSON.stringify(session)}: the host hands one in with the context ahead of every request`,
      );
    return held;
  }
}

// [LAW:single-enforcer] Admission and collector pushes take the same rule: the
// document replaces the held one, except that a document structurally equal to
// it keeps the held object, so its readers need not wake.
function nextDocument(
  document: WorldState,
  held: WorldState | undefined,
): WorldState {
  return held !== undefined && compareStructural(document, held)
    ? held
    : document;
}
