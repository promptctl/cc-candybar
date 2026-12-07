// What each session's last written render event stated of what went wrong,
// and the one judge of whether a render's event is written.
//
// [LAW:one-source-of-truth] The record is the log's own. The judge spells
// what a render event states of what went wrong from the one value it
// records (the draw names the sources failing, from the same value its
// present hands over), and an event it writes moves the record to what that
// event stated, a failure's included. It judges a render once its reply's fate is known, so
// the record moves in the order the events are written: a frame a client was
// told TIMEOUT for is written and never accepted, and two renders of one
// session settle in either order, so a record of the frames the renderer
// accepted would let a render's silence repeat a state no event stated.

import type { SessionId } from "./foundations/session-id.js";
import type { Failure } from "./foundations/verb-error.js";
import { faultsNote, KEPT_FAULTS } from "../renderer-interface/noted-faults.js";
import { movedSources, type Trouble } from "../renderer-interface/trouble.js";
import { evictedPast, putNewest } from "../utils/recency.js";

// What a render's event states of what went wrong in its session: why its
// checkout could not be located, `null` when it was, and what the frame its
// last draw made for the request met, `null` when no draw made one.
export interface Stated {
  readonly session: SessionId;
  readonly checkoutError: string | null;
  readonly trouble: Trouble | null;
}

// [LAW:types-are-the-program] A render as its event is judged. One that
// answered ok presented a frame, so it states that frame's trouble, and says
// whether its draws ended settled with nothing drawn pending. A failure is
// never clean, and states what it reached, `null` when it ended before its
// checkout was looked up.
export type Rendered =
  | {
      readonly outcome: { readonly kind: "ok" };
      readonly clean: boolean;
      readonly stated: Stated & { readonly trouble: Trouble };
    }
  | {
      readonly outcome: Failure;
      readonly clean: false;
      readonly stated: Stated | null;
    };

// The fields the judge spells of what went wrong.
type StatedField = "checkoutError" | "faults" | "sourcesMoved" | "whole";

// [LAW:types-are-the-program] A plain render writes no event. A written one
// carries what it states of what went wrong: its checkout's error, and of its
// frame, the faults (`kept` while they are the ones its session last stated),
// the sources whose failure started, changed or stopped, and whether those
// were stated whole, against nothing.
export type Verdict =
  | { readonly kind: "plain" }
  | {
      readonly kind: "written";
      readonly notes: Readonly<Partial<Record<StatedField, string>>>;
    };

// A session's record: what its written events last stated, its frame's
// trouble `null` until one stated it.
type LastStated = Omit<Stated, "session">;

// [LAW:carrying-cost] A record per session a render stated something of. One
// dropped only states itself whole again, so this is a cache's bound and
// decides nothing of the session.
const MAX_SESSIONS = 256;

const PLAIN: Verdict = { kind: "plain" };
const NOTHING_STATED: Verdict = { kind: "written", notes: {} };

export class StatedTroubles {
  private readonly stated = new Map<SessionId, LastStated>();
  // The log's breaks when the record was last judged against.
  private breaksThen = 0;

  // `breaks` is how many times the log has broken off since it began.
  constructor(
    private readonly breaks: () => number,
    private readonly maxSessions = MAX_SESSIONS,
  ) {}

  // [LAW:single-enforcer] A render went plainly when it was clean, its client
  // took the answer, and what it met that went wrong is what its session's
  // last event stated. Any other render is written, stating what it reached,
  // and that becomes the record.
  judge({ clean, stated }: Rendered, delivered: boolean): Verdict {
    // [LAW:one-source-of-truth] The record is the log's own only while the
    // file the log writes holds every line it was handed. A break (a line
    // dropped or refused, a file rotated or replaced) may take a line the
    // record holds, so it forgets every session's record, and each session's
    // next render is written whole, into the file written now.
    const breaks = this.breaks();
    if (breaks !== this.breaksThen) {
      this.stated.clear();
      this.breaksThen = breaks;
    }
    if (stated === null) return NOTHING_STATED;
    const { session, checkoutError, trouble } = stated;
    const prior = this.stated.get(session);
    // [LAW:one-source-of-truth] The checkout's error is stated by every
    // render that looked it up, so a record holds it from its first event.
    const notes: Partial<Record<StatedField, string>> = {
      checkoutError: checkoutError ?? "-",
    };
    let kept = prior !== undefined && prior.checkoutError === checkoutError;
    if (trouble !== null) {
      // A record with no frame's trouble spells the faults whole, so a
      // session's first frame is never kept: it is written.
      const before = prior?.trouble ?? null;
      const moved = movedSources(trouble.failedSources, before?.failedSources);
      notes.faults = faultsNote(trouble.faults, before?.faults);
      notes.sourcesMoved = moved.join(",") || "-";
      // [LAW:nothing-unseen] Stated against nothing (a session's first frame,
      // or one whose record was forgotten), every failing source is listed as
      // moved, which this tells from every failure starting at once.
      notes.whole = before === null ? "Y" : "N";
      kept &&= notes.faults === KEPT_FAULTS && moved.length === 0;
    }
    // [LAW:single-enforcer] Clean only an ok render can be, and delivered
    // only the connection's flush can say.
    const plain = clean && delivered && kept;
    // [LAW:carrying-cost] Every render moves its session to the newest, so
    // the one forgotten is the one rendered longest ago, and its next event
    // is written whole. What a render did not reach stands as last stated; a
    // plain render's statement is the one the record holds.
    putNewest(this.stated, session, {
      checkoutError,
      trouble: trouble ?? prior?.trouble ?? null,
    });
    evictedPast(this.stated, this.maxSessions);
    return plain ? PLAIN : { kind: "written", notes };
  }
}
