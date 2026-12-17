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
import type { Subscriptions } from "../renderer-interface/interface.js";
import { sectionsOfSighting } from "../daemon/foundations/session-sighting.js";
import type { StartupAnimation } from "../config/animation-settings.js";
import type { TerminalLane } from "../config/lanes.js";
import type { Frame } from "../render/frame.js";
import type { Readings } from "../utils/instant.js";
import type { DaemonLogger } from "../utils/logger.js";
import { textHash } from "../utils/seed.js";
import { AnimationPreviews } from "./animation-previews.js";
import {
  drawStartup,
  startupAnimations,
  selectStartup,
  type Startup,
  type StartupChange,
  type StartupEvent,
  type StartupView,
} from "./terminal-startup.js";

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
}

export class WorldStates {
  readonly previews = new AnimationPreviews();
  private readonly live = observable.map<SessionId, LiveSession>(undefined, {
    deep: false,
  });
  // [LAW:no-ambient-temporal-coupling] Startup shares its session's lifetime.
  // Receipts update this map without waking views that read the request and
  // document. The feed advances startup at the frame's own deadline.
  private readonly startups = new Map<SessionId, Startup>();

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
    const admitted = admitStartup && !this.startups.has(session);
    if (admitted)
      this.startups.set(session, { kind: "admitted", seed: textHash(session) });
    if (held?.context !== context || held.document !== next) {
      const request =
        held?.context === context ? held.request : takenRequestOf(context);
      runInAction(() =>
        this.live.set(session, { context, request, document: next }),
      );
    }
    if (admitted) this.startupEvent(session, "admitted");
  }

  selectStartupLanes(lanes: Subscriptions["lanes"]): void {
    for (const [session, startup] of this.startups) {
      const lane = lanes[session]?.lane;
      if (lane === undefined) continue;
      const selected = selectStartup(startup, lane);
      if (selected === startup) continue;
      this.startups.set(session, selected);
      if (selected.kind === "finished")
        this.startupEvent(
          session,
          "other-renderer",
          "lane" in startup ? startup.lane : undefined,
        );
    }
  }

  sampleStartup(
    session: SessionId,
    frame: Frame,
    view: StartupView,
    readings: Readings,
    choice: StartupAnimation,
  ): { frame: Frame; change?: StartupChange } {
    const startup = this.startups.get(session);
    return startup
      ? drawStartup(startup, frame, view, readings, startupAnimations(choice))
      : { frame };
  }

  // [LAW:effects-at-boundaries] A receipt can advance only the admission
  // it sampled. Two draws may have seen the same ready state before delivery.
  acceptStartup(
    session: SessionId,
    { from, next, event }: StartupChange,
  ): void {
    if (this.startups.get(session) !== from) {
      this.startupEvent(session, `superseded:${event}`, from.lane);
      return;
    }
    this.startups.set(session, next);
    this.startupEvent(session, event, from.lane);
  }

  // [LAW:nothing-unseen] A lane names the entrance being reported, even
  // when a switch to a different renderer ends it before the first draw.
  private startupEvent(
    session: SessionId,
    event: StartupEvent,
    lane?: TerminalLane,
  ): void {
    const source = lane === undefined ? "" : ` lane=${lane}`;
    this.log(
      "info",
      `terminal startup sid=${JSON.stringify(session)}${source} ${event}`,
    );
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
    this.previews.drop(session);
    this.startups.delete(session);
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
