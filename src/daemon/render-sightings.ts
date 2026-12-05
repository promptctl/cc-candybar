// The latest render request by session and client role, as daemon-stats reads it.
//
// [LAW:no-ambient-temporal-coupling] Held in memory. A new request replaces
// its role's record, and a session that stops rendering only ages. Two
// clients such as the statusline and frames retain separate sightings.
// The native statusline, its Node fallback and an older client that did
// not report its identity share the statusline's role.

import type { SessionId } from "./foundations/session-id.js";
import type { CheckedHookData } from "../renderer-interface/request-context.js";
import { rateLimitsOf } from "../utils/hook-sections.js";
import type { Instant } from "../utils/instant.js";
import { answeredOf, roleOf } from "./foundations/sighting-roles.js";
import { evictedPast, putNewest } from "../utils/recency.js";
import {
  type RateLimitsSeen,
  type TranscriptSaid,
  type RenderSaid,
  type RoledSaid,
  type RenderSighting,
  SIGHTINGS_KEPT,
} from "./foundations/sightings";

export function rateLimitsSeen(hookData: CheckedHookData): RateLimitsSeen {
  const windows = rateLimitsOf(hookData);
  if (
    windows.kind === "ok" &&
    (windows.value.five_hour !== undefined ||
      windows.value.seven_day !== undefined)
  ) {
    return "carried";
  }
  return answeredOf(hookData) === "no" ? "unanswered" : "missing";
}

export function transcriptSaid(hookData: CheckedHookData): TranscriptSaid {
  return {
    path: hookData.transcript_path,
    answered: answeredOf(hookData) === "yes",
  };
}

// [LAW:single-enforcer] The render path records arrivals and settlements in
// request order. Daemon-stats reads those records.
export class RenderSightings {
  private readonly seen = new Map<
    string,
    {
      readonly sessionId: SessionId;
      readonly said: RoledSaid;
      readonly at: Instant;
      readonly order: number;
    }
  >();

  // `order`: the request's arrival order. Renders settle out of order — the
  // day's first seed, a PR lookup — so a request that settles after a newer
  // one of the same session and role is not its latest, and is dropped; its
  // own settling replaces its arrival.
  see(
    sessionId: SessionId,
    said: RenderSaid,
    at: Instant,
    order: number,
  ): void {
    const role = roleOf(said.client);
    // JSON, so no session id can spell another sighting's key.
    const key = JSON.stringify([sessionId, role]);
    const known = this.seen.get(key);
    if (known !== undefined && known.order > order) return;
    // [LAW:single-enforcer] Put newest, so the map's order is the order
    // of last renders and the one forgotten is the sighting longest without
    // one.
    putNewest(this.seen, key, {
      sessionId,
      said: { ...said, role },
      at,
      order,
    });
    evictedPast(this.seen, SIGHTINGS_KEPT);
  }

  list(now: Instant): readonly RenderSighting[] {
    return [...this.seen.values()].map(({ sessionId, said, at }) => ({
      ...said,
      sessionId,
      ago: now - at,
    }));
  }
}
