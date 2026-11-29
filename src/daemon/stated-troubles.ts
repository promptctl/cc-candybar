// What each session's last render event stated of what went wrong, and the
// one judge of whether a render's event is written.
//
// [LAW:one-source-of-truth] The record is the log's own: it moves only as an
// event is written, to what that event states. A record of the frames the
// renderer accepted would not do, since a frame a client was told TIMEOUT for
// is written and never accepted, and two renders of one session settle in
// either order: the next render's silence would then repeat a state no event
// stated, and a failure that cleared would never be said to.

import type { SessionId } from "./foundations/session-id.js";
import { faultsNote, KEPT_FAULTS } from "../renderer-interface/noted-faults.js";
import { movedSources, type Trouble } from "../renderer-interface/trouble.js";

// Past this many sessions the one rendered longest ago is forgotten, and its
// next render's event is written whole.
const MAX_SESSIONS = 256;

// What a render's event states of what went wrong: what its frame met, and
// why its checkout could not be located, `null` when it was.
export interface Stated extends Trouble {
  readonly checkoutError: string | null;
}

// [LAW:types-are-the-program] A render that presented a frame, as its event's
// writer judges it: whether its draws ended settled with nothing drawn
// pending, and what the event would state.
export interface Drew {
  readonly session: SessionId;
  readonly clean: boolean;
  readonly stated: Stated;
}

// A render as it ended: whether its outcome was ok, whether its client took
// the answer (it was not told TIMEOUT and did not hang up), and the frame it
// presented, `null` for none.
export interface Rendered {
  readonly ok: boolean;
  readonly taken: boolean;
  readonly drew: Drew | null;
}

// [LAW:types-are-the-program] A plain render writes no event. A written one
// carries the notes that say what moved since the session's last event: its
// faults, `kept` while they are the ones it stated, and the sources whose
// failure started, changed or stopped.
export type Verdict =
  | { readonly kind: "plain" }
  | {
      readonly kind: "written";
      readonly notes: Readonly<Record<string, string>>;
    };

const PLAIN: Verdict = { kind: "plain" };
const NOTHING_STATED: Verdict = { kind: "written", notes: {} };

export class StatedTroubles {
  private readonly stated = new Map<SessionId, Stated>();

  constructor(private readonly maxSessions = MAX_SESSIONS) {}

  // [LAW:single-enforcer] A render went plainly when its outcome was ok, its
  // client took it, its draws ended settled with nothing drawn pending, and
  // what it met that went wrong is what its session's last event stated. Any
  // other render is written, and what it states becomes the record. A render
  // that presented no frame states nothing of it, and leaves the record.
  judge({ ok, taken, drew }: Rendered): Verdict {
    if (drew === null) return NOTHING_STATED;
    const { session, clean, stated } = drew;
    const prior = this.stated.get(session);
    // A session with nothing stated has its faults spelled whole, so it is
    // never kept: its first render is written.
    const faults = faultsNote(stated.faults, prior?.faults);
    const moved = movedSources(stated.failedSources, prior?.failedSources);
    const kept =
      faults === KEPT_FAULTS &&
      moved.length === 0 &&
      prior?.checkoutError === stated.checkoutError;
    // Every render moves its session to the newest, so the one forgotten is
    // the one rendered longest ago. A kept render's is what the record held.
    this.stated.delete(session);
    this.stated.set(session, stated);
    for (const oldest of this.stated.keys()) {
      if (this.stated.size <= this.maxSessions) break;
      this.stated.delete(oldest);
    }
    if (ok && taken && clean && kept) return PLAIN;
    return {
      kind: "written",
      notes: { faults, sourcesMoved: moved.join(",") || "-" },
    };
  }
}
