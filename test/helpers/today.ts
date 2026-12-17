import { SAMPLE_CALENDAR } from "../../scripts/lib/draw-fixtures/sample-region.js";
import type {
  DaySums,
  SessionUsageStore,
} from "../../src/daemon/cache/session-usage-store";
import { oneDay, projectToday } from "../../src/daemon/foundations/today-facts";
import { todayReading } from "../../src/daemon/readings";
import type { ClaudeHookData } from "../../src/utils/claude";
import type { References } from "../../src/utils/references";
import type { Instant } from "../../src/utils/instant";
import { PENDING } from "../../src/utils/outcome";
import { laneOutcome } from "./answered";
import { sessionIdOf } from "../../src/daemon/foundations/session-id";
import { claudeTodayTarget } from "../../src/agents/claude-code";

import { claudeTranscript } from "./transcript-windows";
// `today` once its set's first scan has landed: the set declared, the
// session's own refresh and the scan awaited here, then the day of the fact
// at `at`.
export async function todayInfo(
  store: SessionUsageStore,
  references: References,
  hookData: ClaudeHookData,
  claudeConfigDir: string,
  at: Instant,
) {
  const lane = store.declareToday(
    references,
    claudeTodayTarget([claudeConfigDir]),
  );
  await store
    .refresh(sessionIdOf(hookData.session_id), claudeTranscript(hookData.transcript_path), "change")
    .usage();
  await laneOutcome(lane, "today's set after its first scan");
  return projected(store, lane, hookData, at);
}

// `today` as a frame reads it: the lane as it stands, a set no scan has
// answered being not answered yet.
export function todayNow(
  store: SessionUsageStore,
  references: References,
  hookData: ClaudeHookData,
  claudeConfigDir: string,
  at: Instant,
) {
  const lane = store.declareToday(
    references,
    claudeTodayTarget([claudeConfigDir]),
  );
  if (lane.current().kind === "pending") return PENDING;
  return projected(store, lane, hookData, at);
}

// The `today` fact as the document reads it (`todayReading`), projected at the
// draw's instant: what a draw shows.
function projected(
  store: SessionUsageStore,
  lane: ReturnType<SessionUsageStore["declareToday"]>,
  hookData: ClaudeHookData,
  at: Instant,
) {
  const fact = todayReading(lane, store, sessionIdOf(hookData.session_id));
  return fact.kind === "ok" ? projectToday(fact.value, at, SAMPLE_CALENDAR) : fact;
}

// The day sums of a directory set holding one day: `cost` and `tokens` on the
// day `at` falls in, with no roots.
export function sumsOf(at: Instant, cost: number, tokens: number): DaySums {
  return { roots: [], sums: oneDay(SAMPLE_CALENDAR, at, cost, tokens) };
}
