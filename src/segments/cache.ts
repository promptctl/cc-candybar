// Prompt-cache warmth provider.
//
// Anthropic's prompt cache has a fixed TTL (1h): each turn that reads or
// creates cache entries refreshes it, and after the TTL the next turn pays
// full cache-creation cost again. This provider answers one question — when
// does the current session's cache go cold? — by tail-reading the transcript
// for the most recent entry that touched the cache and projecting its
// timestamp forward by the TTL.
//
// [LAW:dataflow-not-control-flow] The datum is a single epoch instant, not a
// rendered string. Whether the timer shows "12m", "cold", or hides entirely,
// and what color it takes, are all functions of this one number evaluated in
// the DSL template — the same shape block/weekly use with `resetsAt`. The
// provider carries no display policy.
//
// [LAW:types-are-the-program] The return is `Outcome<number>`: a known expiry
// instant (`ok`), "no cache activity found" (`absent` — no transcript yet, or
// no cache-bearing entry), or a real read failure (`failed` — the transcript
// exists but couldn't be read). Absent becomes a missing payload field, which
// the segment's `when` predicate reads as hidden; failed reaches the payload
// boundary, the one place that logs it — there is no "0 means hidden"
// ambiguity to defend against downstream, and no failure dressed as absence.

import { ObservableLru } from "../utils/observable-lru.js";
import {
  ABSENT,
  ok,
  PENDING,
  type Outcome,
  type Reading,
} from "../utils/outcome.js";
import type {
  RefreshLedger,
  RefreshTrigger,
  Refreshes,
} from "../utils/refresh-ledger.js";
import type { SourceStats } from "../utils/keyed-source.js";
import { valueOf } from "../utils/logfmt.js";
import {
  readTailText,
  statVersion,
  type Stamp,
} from "../utils/transcript-fs.js";
import { lineOf } from "../utils/transcript-line.js";
import type {
  TranscriptFormat,
  TranscriptRef,
} from "../utils/transcript-types.js";
import { elapsedMs, type Timekeeper } from "../time.js";

const TAIL_CHUNK = 64 * 1024;
const TAIL_MAX = 1 * 1024 * 1024;

// [LAW:types-are-the-program] The dialect's cache `hit` is a cheap CANDIDATE
// filter, not the authority. It
// matches any line mentioning a non-zero cache-token field, which includes a
// line whose *message content* merely quotes the string (a pasted JSON snippet,
// a transcript of a review discussing these very fields). The authoritative
// check is the parsed `message.usage` value — the regex only avoids JSON.parsing
// every line; a match is verified before its timestamp is trusted. The `[1-9]`
// rejects the `":0` common case so most non-cache lines never reach the parser.

// [LAW:one-source-of-truth] A candidate line's millisecond timestamp ONLY if
// its `message.usage` actually records positive cache activity, read through
// the one line reading. A content-only mention, a partial line or one the
// reading drops (the usage fold reports that one) yields null, so a
// false-positive regex match can never set the timer warm.
function cacheActivityTs(
  line: string,
  format: TranscriptFormat,
): number | null {
  const read = lineOf(line, format);
  if (read.kind !== "entry") return null;
  const usage = read.entry.message.usage;
  // A message that wrote no usage touched no cache.
  if (usage === undefined) return null;
  const positive =
    usage.cache_read_input_tokens > 0 || usage.cache_creation_input_tokens > 0;
  return positive ? read.entry.timestampMs : null;
}

// One entry per session that rendered; bounded like the transcript folds.
const MAX_SESSIONS = 256;

interface Known {
  readonly stamp: Stamp | undefined;
  readonly outcome: Outcome<number>;
}

// [LAW:single-enforcer] The one owner of each session's cache expiry
// (brandon-unfiled-3248.8ro6, step 3): the session's transcript lanes
// re-read the transcript's tail only when its stamp moved — a frame, or a
// period over an unchanged transcript, reads nothing — and a draw takes the
// expiry as the last refresh left it.
export class CacheExpiryProvider {
  // Observable, so a view's payload over an expiry is recomputed in the turn
  // a new one is stored.
  private readonly known = new ObservableLru<string, Known>(MAX_SESSIONS);
  // [LAW:no-silent-failure] Each read of the tail is one event, a failed one at
  // warn; an answer believed under its stamp reads nothing, and logs nothing.
  private readonly refreshes: Refreshes<RefreshTrigger>;

  constructor(
    // [LAW:effects-at-boundaries] Times each read of the tail.
    private readonly clock: Pick<Timekeeper, "monotonic">,
    ledger: RefreshLedger,
  ) {
    this.refreshes = ledger.declare<RefreshTrigger>({
      name: "cache",
      scope: "session",
      refresh: ["first", "period", "change"],
      lines: [],
    });
  }

  // The session's refresh, which its transcript's watch and period make.
  async refresh(
    sessionId: string,
    transcript: TranscriptRef,
    by: RefreshTrigger,
  ): Promise<Outcome<number>> {
    const stamp = statVersion(transcript.path);
    const prior = this.known.get(sessionId);
    // No stamp is a transcript no stat could see, and a failure is no answer
    // about the stamp it was read at: both are read again, never believed
    // unchanged.
    if (
      prior !== undefined &&
      stamp !== undefined &&
      prior.stamp === stamp &&
      prior.outcome.kind !== "failed"
    ) {
      // The answer stands: a use, which wakes no view reading it.
      this.known.touch(sessionId);
      return prior.outcome;
    }
    const outcome = await this.read(sessionId, transcript, stamp, by);
    this.known.set(sessionId, { stamp, outcome });
    return outcome;
  }

  // The expiry as the session's last refresh left it, for a draw.
  expiryOf(sessionId: string): Reading<number> {
    return this.known.get(sessionId)?.outcome ?? PENDING;
  }

  getStats(): SourceStats {
    const { refreshes, failures, abandoned, lastMs } = this.refreshes.record();
    return { entries: this.known.size, refreshes, failures, abandoned, lastMs };
  }

  private async read(
    sessionId: string,
    transcript: TranscriptRef,
    stamp: Stamp | undefined,
    by: RefreshTrigger,
  ): Promise<Outcome<number>> {
    const startedAt = this.clock.monotonic();
    const outcome = await cacheExpiresAt(transcript);
    this.refreshes.recorded(
      `sid=${valueOf(sessionId)} stamp=${valueOf(stamp ?? "")}`,
      by,
      outcome,
      elapsedMs(this.clock, startedAt),
    );
    return outcome;
  }
}

/**
 * Epoch *seconds* at which the session's prompt cache expires; `absent` when
 * no cache-bearing transcript entry can be found; `failed` when the
 * transcript exists but couldn't be read. Seconds (not millis) to match the
 * unit of block/weekly `resetsAt`, so the DSL composes
 * `minutesUntilReset .cache.expiresAt` with no unit translation.
 */
export async function cacheExpiresAt(
  transcript: TranscriptRef,
): Promise<Outcome<number>> {
  // A dialect whose provider states no cache lifetime has no expiry to read.
  const { cache } = transcript.format;
  if (cache === null) return ABSENT;
  const lastCacheMs = await findLastCacheActivityTs(transcript, cache.hit);
  if (lastCacheMs.kind !== "ok") return lastCacheMs;
  return ok(Math.floor((lastCacheMs.value + cache.ttlMs) / 1000));
}

// Tail-read the JSONL transcript and return the millisecond timestamp of the
// last entry with cache activity. The relevant entry is almost always within
// the final few KB, so the common case reads one TAIL_CHUNK; only a transcript
// whose last cache hit is deeper grows to TAIL_MAX. [LAW:single-enforcer] both
// reads go through the gated transcript-fs seam (readTail), so this scanner is
// bounded with every other transcript read instead of blocking the event loop
// on synchronous fs.
async function findLastCacheActivityTs(
  { path, format }: TranscriptRef,
  hit: RegExp,
): Promise<Outcome<number>> {
  for (const maxBytes of [TAIL_CHUNK, TAIL_MAX]) {
    const tail = await readTailText(path, maxBytes);
    // absent (no transcript yet) and failed (unreadable) both end the scan;
    // the outcome carries which one happened to the payload boundary.
    if (tail.kind !== "ok") return tail;
    const ts = scanLastCacheTs(
      tail.value.text,
      tail.value.fromStart,
      format,
      hit,
    );
    if (ts != null) return ok(ts);
    // The window reached the file start: the whole transcript is scanned, no
    // hit exists — growing further would re-read the same bytes.
    if (tail.value.fromStart) return ABSENT;
  }
  return ABSENT;
}

function scanLastCacheTs(
  text: string,
  fromStart: boolean,
  format: TranscriptFormat,
  hit: RegExp,
): number | null {
  const lines = text.split("\n");
  // When the window doesn't start at the file beginning, the first line is
  // likely a partial JSON object — skip it so we never mis-parse a fragment.
  const start = fromStart ? 0 : 1;
  for (let i = lines.length - 1; i >= start; i--) {
    const line = lines[i];
    if (!line || !hit.test(line)) continue; // cheap candidate filter
    const ts = cacheActivityTs(line, format); // authoritative: parsed usage must be > 0
    if (ts != null) return ts;
  }
  return null;
}
