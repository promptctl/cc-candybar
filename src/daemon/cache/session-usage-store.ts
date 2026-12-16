import { dirname } from "node:path";

import { observable, runInAction, type IObservableValue } from "mobx";

import {
  type TranscriptUsage,
  type TokenBreakdown,
} from "../../segments/session";
import type { Host } from "../../host";
import { costOf, tokenCounts, type PriceTable, type Prices } from "./pricing";
import {
  findAgentTranscripts,
  foldAppended,
  longLineLog,
  unlessGone,
  type Folded,
} from "../../utils/claude";
import { turnOpenAfter, type ParsedEntry } from "../../utils/transcript-line";
// [LAW:single-enforcer] The once-per-day seed's directory walk shares the same
// in-flight-I/O budget (gn4.2) as every other transcript scan.
import {
  readdir as gatedReaddir,
  stat as gatedStat,
  statVersion,
  type Stamp,
  transcriptVersion,
  type TranscriptWindows,
} from "../../utils/transcript-fs";
import type { TodayTarget, TranscriptListing } from "../../agents/types.js";
import type { TranscriptRef } from "../../utils/transcript-types";

import { SingleFlight } from "../../utils/single-flight";
import { parseSessionId, type SessionId } from "../foundations/session-id";
import {
  failed,
  ok,
  PENDING,
  type Failed,
  type Ok,
  type Outcome,
  type Reading,
} from "../../utils/outcome";
import { quietLogger, type DaemonLogger } from "../../utils/logger";
import { settledLane, type Lane } from "../../utils/reading";
import { valueOf } from "../../utils/logfmt";
import type { References } from "../../utils/references";
import {
  KeyedSource,
  NO_WATCH,
  type KeyedSourceStats,
} from "../../utils/keyed-source";
import {
  type RefreshLedger,
  REFRESH_TRIGGERS,
  type RefreshTrigger,
  type Refreshes,
} from "../../utils/refresh-ledger";
import type { Every } from "../../utils/period";
import { elapsedMs, type Timekeeper } from "../../time";
import { Kept } from "../../var-system/store";
import { calendarIn, type ZonedCalendar } from "../../utils/calendar.js";
import {
  dayTotals,
  DayLedgersDraft,
  type DayLedgers,
} from "../foundations/day-ledger";
import type {
  DayUsage,
  SpeedObservation,
  SpeedSample,
} from "../../facts/world-state";
import {
  droppedLinesText,
  unpricedResponsesText,
  unownedSidechainText,
  type UnownedSidechain,
} from "../../utils/transcript-loss";

// [LAW:effects-at-boundaries] The filesystem an agent's transcript listing
// walks: the gated directory read every transcript scan shares, a directory
// gone since its parent's listing being none.
export const TRANSCRIPT_LISTING: TranscriptListing = {
  readdir: async (dir) =>
    (await unlessGone(gatedReaddir(dir, { withFileTypes: true })))?.map(
      (entry) => ({ name: entry.name, isDirectory: entry.isDirectory() }),
    ),
};

// [LAW:one-source-of-truth] The daemon's single owner of per-session usage.
// Per-session records are canonical; the `session` projection (whole-session
// totals) and the `today` projection (cross-session sum of today's per-day
// buckets) are BOTH folds over this one store. There is no second usage cache
// and no per-render whole-tree scan: a render observes the active session's
// change through the single stat it already does, re-parses only that one
// session, and folds in-memory records for everything else.
//
// [LAW:dataflow-not-control-flow] `today` stops being "recompute-if-stale"
// (where the staleness probe — a whole-tree mtime sweep — cost as much as the
// recompute it guarded). The aggregate is derived state maintained
// incrementally: a Claude Code directory's transcript tree is scanned once
// when a render first asks for its `today` (the seed), to make records for
// sessions that did work before this daemon saw them; every render after that
// is a single-file stat plus a lookup. A session that never renders (headless
// `claude -p`, the Agent SDK) is kept current by RESCANNING the tree on the
// directory's own period while a home references it — the seed again, which over
// warm records is a stat per transcript plus the bytes appended since the last
// scan (measured: ~75 ms over 6k transcripts).
//
// [LAW:one-source-of-truth] `today` is derived, never summed by its reader:
// records live in an observable map, and each directory's day sums are a kept
// computed over it, so a frame's `today` is one lookup that changes in the
// turn a record does (brandon-unfiled-3248.8ro6, step 3).

// How many recent samples the burn-rate ring retains per session. A
// write-cadence trend, not an archive: enough to fill a wide sparkline cell,
// capped so a long session can't grow it without bound. The window the
// sparkline draws is a tail slice of this (the `width` arg), so this only sets
// the ceiling.
const SPEED_RING_CAPACITY = 64;

function speedSampleOf(
  { sums, turnOpen }: SessionRecord,
  atMs: number,
): SpeedSample {
  // Prompt-side = raw input plus both cache lanes (all tokens fed to the model);
  // output = generated. total = the same sum the store's `tokens` projection
  // uses, so `total === input + output`. A session no response is folded for
  // counts zero.
  const b = sums.breakdown;
  const input = b.input + b.cacheCreation + b.cacheRead;
  const output = b.output;
  return { input, output, total: input + output, atMs, turnOpen };
}

// [LAW:types-are-the-program] What a session's files sum to, as the store
// holds it: every sum a number, zero for a session no response is folded for.
// The nulls the `session` payload states for that session are its
// projection's (usageFrom), so the store's own readers of the sums ask
// nothing.
interface SessionSums {
  // Responses whose usage is folded.
  readonly responses: number;
  // Those of them no price was found for, which `cost` leaves out.
  readonly unpriced: number;
  readonly cost: number;
  readonly breakdown: TokenBreakdown;
}

interface SessionRecord {
  // [LAW:one-source-of-truth] `files` is canonical (main transcript + agent
  // sidechains, each its own incremental FileFold, which carries the lines it
  // dropped); `sums`/`days` are derived beside mergeFolds and re-synced on
  // every ingest — the single writer.
  files: Map<string, Folded<FileFold>>;
  // Each sidechain whose first line cannot say whose it is, which no file in
  // `files` stands for. Kept so the record that replaces this one logs only
  // the ones it adds.
  unowned: readonly UnownedSidechain[];
  sums: SessionSums;
  days: DayLedgers;
  turnOpen: boolean;
  // The main transcript's stamp at the fold, null while none has been read.
  transcriptStamp: Stamp | null;
  // null for a session nothing has been folded for.
  transcriptPath: string | null;
}

// Everything the store holds for one session, living exactly as long as the
// session is seen: the slot exists once something is stored for it (a record,
// a speed sample), every render or scan asking about it moves `lastSeenAt`,
// and `sweepStale` drops the slot whole. [LAW:types-are-the-program] The
// record and the speed ring hang off the one slot, so neither can outlive the
// other — a session that renders before its transcript has bytes holds a ring
// and no record, and is swept on the same clock.
// [LAW:types-are-the-program] `record` is readonly: a record lands by
// replacing the slot in the observable map (`stored`), the write the day sums
// see, so a write in place — which they would not — does not compile.
interface SessionSlot {
  lastSeenAt: number;
  readonly record: SessionRecord;
  // [LAW:no-ambient-temporal-coupling] How many records have landed in this
  // slot: a fold stores only over the count it started from.
  readonly landed: number;
  // [LAW:one-source-of-truth] The recent tok/s observations, a bounded ring
  // (oldest→newest). tok/s is a derivative of the SAME token totals the record
  // owns; the baseline (prior counts + time) is the ring's last element, not a
  // parallel counter. The burn-rate sparkline folds over the whole ring; tok/s
  // folds over its final pair. A refresh that sees a new stamp appends one
  // sample; the pure delta math is render-payload's.
  readonly ring: SpeedSample[];
  // The transcript stamp the ring's last sample was taken at: one sample per
  // stamp, so a period over an unchanged transcript moves no rate.
  sampledAt: Stamp | undefined | null;
  // What the session's last refresh answered, which a draw reads as they
  // stand: the record's ingest — `null` when it worked, else why it failed —
  // and the speed observation it took. Observable, so a view's payload over
  // them is recomputed in the turn they land, and boxes of their own, so a
  // refresh's answer moves no day sum.
  readonly failure: IObservableValue<string | null>;
  readonly speed: IObservableValue<Outcome<SpeedObservation> | undefined>;
}

// One refresh of a session: the stamp it observed, and the record that
// refresh answered.
interface SessionRefresh {
  readonly stamp: Stamp | undefined;
  readonly record: Promise<Ingested>;
}

// [LAW:types-are-the-program] What an ingest answers: the session's record,
// the empty one when it has no transcript to read, or why it could not read.
type Ingested = Ok<SessionRecord> | Failed;

// What one refresh of a session reads of its record: each lane over the one
// ingest it makes.
export interface SessionLanes {
  usage(): Promise<Outcome<TranscriptUsage>>;
  speed(nowMs: number): Promise<Outcome<SpeedObservation>>;
}

// What one caller's ingests did. A session's refreshes share the store's
// running tally — the usage cache's hit rate, which a render event reports as
// it stands; each scan keeps its own, reported on its event, so a rescan over
// thousands of warm records cannot pass for a session's refreshes.
interface IngestTally {
  hits: number;
  misses: number;
}

// What one scan of a directory set did: the sessions recent enough to hold a
// `today` entry, and how many of them it had to read — over warm records, the
// ones that changed since the last scan.
interface Scanned {
  readonly sessions: number;
  readonly read: number;
}

const DEFAULT_STALE_AGE_MS = 24 * 60 * 60 * 1000;
const SWEEP_INTERVAL_MS = 5 * 60 * 1000;
// How far behind a never-rendering session's work `today` may run, and how
// soon a scan that failed — which is `today`'s failure until one lands — is
// tried again.
const DEFAULT_RESCAN: Every = { okMs: 60 * 1000, failedMs: 10 * 1000 };
// Directory sets without live references whose last scan is kept: a user has few
// Claude Code directories, and a referenced one is never dropped.
const MAX_UNREFERENCED_SCANS = 8;
// Mirrors the transcript-fs gate width: the seed's parse fan-out is bounded by
// the same constant as the I/O it drives, so a scan can never re-create the
// unbounded burst gn4 exists to kill.
const SEED_CONCURRENCY = 8;

const EMPTY_USAGE: TranscriptUsage = {
  calculatedCost: null,
  unpriced: 0,
  tokens: null,
  tokenBreakdown: null,
};

function emptyBreakdown(): TokenBreakdown {
  return { input: 0, output: 0, cacheCreation: 0, cacheRead: 0 };
}

// [LAW:types-are-the-program] A session nothing has been folded for, built
// fresh for each slot: no transcript read, so no stamp and no path, and its
// sums and days are the merge of no files.
const emptyRecord = (): SessionRecord => {
  const files = new Map<string, Folded<FileFold>>();
  return {
    files,
    unowned: [],
    ...mergeFolds(files),
    turnOpen: false,
    transcriptStamp: null,
    transcriptPath: null,
  };
};

function addBreakdown(into: TokenBreakdown, add: TokenBreakdown): void {
  into.input += add.input;
  into.output += add.output;
  into.cacheCreation += add.cacheCreation;
  into.cacheRead += add.cacheRead;
}

// [LAW:one-source-of-truth] The incremental fold of ONE append-only transcript
// file (a session's main transcript or one agent sidechain): the sums over
// every response seen so far, and whether its turn is open after
// the last entry. The cursor marking the bytes folded is the `Folded` pair's,
// never a field of its own here.
// The session aggregate is the MERGE of its files' folds (mergeFolds), so a file
// rewritten by /compact re-folds in isolation without disturbing the others.
interface FileFold {
  entries: number; // responses whose usage is folded (0 ⇒ empty session, all-null)
  cost: number; // of the responses a price was found for
  // The responses no price was found for, by the model they name (null for
  // none): their cost is left out of `cost` and the day sums.
  unpriced: ReadonlyMap<string | null, number>;
  breakdown: TokenBreakdown;
  days: DayLedgers; // keys >= seed cutoff only (pruned on fold)
  // An agent sidechain's entries move no turn (turnOpenAfter), so only the
  // main transcript's fold can be open.
  turnOpen: boolean;
  // The API response the last usage folded came from (responseOf).
  response: string | undefined;
}

const EMPTY_FILE_FOLD: FileFold = {
  entries: 0,
  cost: 0,
  unpriced: new Map(),
  breakdown: emptyBreakdown(),
  days: new Map(),
  turnOpen: false,
  response: undefined,
};

// [LAW:one-source-of-truth] The API response an entry belongs to. Claude Code
// writes each content block of one response as its own entry, in a run, and
// every entry of the run repeats the response's usage: the usage is the
// response's, counted once, at the run's first entry. A message with no id
// is a response of its own.
function responseOf(entry: ParsedEntry): string | undefined {
  const id = entry.message.id;
  return id === undefined ? undefined : `${id}:${entry.requestId ?? ""}`;
}

// [LAW:effects-at-boundaries] The fold step: NEW entries onto a file fold,
// returning a fresh FileFold (the state is never mutated) so two concurrent
// refolds sharing one prior snapshot can't corrupt each other. A rewritten
// file is foldAppended's to start over from EMPTY_FILE_FOLD. `keep` is the
// oldest day whose ledger is kept: dayKey strings sort lexically ==
// chronologically, so "keep recent" is a string comparison.
//
// [LAW:one-source-of-truth] Session cost and day cost use the SAME priced value:
// an entry lacking costUSD is priced once, by the table the refold read, and
// that figure feeds BOTH the session total and its day bucket, so `today` is
// not silently under-counted for un-costed entries.
async function foldFile(
  state: FileFold,
  entries: readonly ParsedEntry[],
  prices: () => Promise<PriceTable>,
  keep: string,
  calendar: ZonedCalendar,
): Promise<FileFold> {
  let table: PriceTable | undefined;
  let count = state.entries;
  let cost = state.cost;
  const unpriced = new Map(state.unpriced);
  let turnOpen = state.turnOpen;
  let last = state.response;
  const breakdown = { ...state.breakdown };
  const days = DayLedgersDraft.keeping(state.days, keep);
  for (const entry of entries) {
    turnOpen = turnOpenAfter(turnOpen, entry);
    const { usage, model } = entry.message;
    // [LAW:parse-dont-validate] The parse says whether the message states a
    // usage. One that states none is no response to count, so the sums and
    // the response last counted stand as they were.
    if (!usage.stated) continue;
    const response = responseOf(entry);
    if (response !== undefined && response === last) continue;
    last = response;
    count++;
    const price =
      entry.costUSD ?? costOf((table ??= await prices()), entry.message);
    // [LAW:no-silent-failure] A response no price is found for adds nothing to
    // the sums and is counted, so the store reports what they leave out.
    const charge = { cost: price ?? 0, unpriced: price === null ? 1 : 0 };
    if (price === null) unpriced.set(model, (unpriced.get(model) ?? 0) + 1);
    const counts = tokenCounts(usage);
    cost += charge.cost;
    addBreakdown(breakdown, counts);
    const key = calendar.dayKey(new Date(entry.timestampMs));
    if (key < keep) continue;
    // [LAW:one-source-of-truth] Day cost is the same charge as session cost,
    // so an un-costed entry adds its priced value to `today` too.
    days.record(key, response, { ...charge, ...counts });
  }
  return {
    entries: count,
    cost,
    unpriced,
    breakdown,
    days: days.done(),
    turnOpen,
    response: last,
  };
}

// A session's files folded again: each file's fold, their merge, and the main
// transcript's stamp they were read at.
type Refolded = {
  readonly files: Map<string, Folded<FileFold>>;
  readonly unowned: readonly UnownedSidechain[];
  readonly mainStamp: Stamp | null;
  // Whether the session's turn is open: the main transcript's fold alone,
  // since a sidechain's entries move no turn (turnOpenAfter).
  readonly turnOpen: boolean;
} & ReturnType<typeof mergeFolds>;

// [LAW:nothing-unseen] What a record landing over `prior` owes the daemon's
// log: each loss it holds that `prior` did not. It goes to the log and never
// the bar: a transcript the reader cannot read is the reader's defect, which
// the person at the bar can do nothing about. A file is logged again when the
// lines it drops change, with what it drops now, since the log is the one
// place a loss is seen.
// [LAW:single-enforcer] Only this store reports losses: every fold reads a
// line through the one line reading, so the other folds of the main
// transcript drop the lines this one drops, and only this store folds the
// sidechains.
// [LAW:effects-at-boundaries] Pure: the store's one record write logs them.
// A file's fold, the empty fold for a file not folded.
const foldAt = (
  files: ReadonlyMap<string, Folded<FileFold>>,
  path: string,
): FileFold => files.get(path)?.value ?? EMPTY_FILE_FOLD;

function lossLines(prior: SessionRecord, record: SessionRecord): string[] {
  const logged = new Set(prior.unowned.map((sidechain) => sidechain.path));
  return [
    ...[...record.files].flatMap(([path, { dropped }]) => {
      const before = prior.files.get(path)?.dropped;
      return dropped !== null &&
        (dropped.firstLine !== before?.firstLine ||
          dropped.lines !== before.lines)
        ? [droppedLinesText(path, dropped)]
        : [];
    }),
    ...[...record.files].flatMap(([path, { value }]) => {
      const before = foldAt(prior.files, path).unpriced;
      return [...value.unpriced]
        .filter(([model, responses]) => before.get(model) !== responses)
        .map(([model, responses]) =>
          unpricedResponsesText(path, model, responses),
        );
    }),
    ...record.unowned
      .filter((sidechain) => !logged.has(sidechain.path))
      .map(unownedSidechainText),
  ];
}

// [LAW:effects-at-boundaries] Pure merge of a session's file folds into the
// sums and days its record holds.
function mergeFolds(files: ReadonlyMap<string, Folded<FileFold>>): {
  sums: SessionSums;
  days: DayLedgers;
} {
  let responses = 0;
  let unpriced = 0;
  let cost = 0;
  const breakdown = emptyBreakdown();
  const draft = new DayLedgersDraft();
  for (const { value: f } of files.values()) {
    responses += f.entries;
    for (const n of f.unpriced.values()) unpriced += n;
    cost += f.cost;
    addBreakdown(breakdown, f.breakdown);
    draft.union(f.days);
  }
  return { sums: { responses, unpriced, cost, breakdown }, days: draft.done() };
}

// [LAW:one-source-of-truth] The `session` payload's reading of a session's
// sums, and the one place a sum becomes a null: a session no response is
// folded for states no totals, which is not totals of zero, and the payload
// drops each field of it.
function usageFrom(sums: SessionSums): TranscriptUsage {
  const { responses, unpriced, cost, breakdown } = sums;
  if (responses === 0) return EMPTY_USAGE;
  return {
    // A session none of whose responses could be priced has no cost to
    // state, which is not a cost of nothing.
    calculatedCost: responses > unpriced ? cost : null,
    unpriced,
    tokens:
      breakdown.input +
      breakdown.output +
      breakdown.cacheCreation +
      breakdown.cacheRead,
    tokenBreakdown: breakdown,
  };
}

// Whether a transcript path lies under one of a directory set's `projects/`
// roots — exactly when its session's `today` is that set's. A session nothing
// was folded for lies under none.
function under(path: string | null, roots: readonly string[]): boolean {
  return path !== null && roots.some((root) => path.startsWith(root));
}

// [LAW:effects-at-boundaries] One directory set's day sums: each day some
// record under its roots holds a ledger for, every response in them counted
// once, however many of the records hold a copy of it. Keyed by the records'
// own days, so it reads no clock — the day `today` reads off it is the frame's.
function daySumsOver(
  slots: Iterable<SessionSlot>,
  roots: readonly string[],
): Readonly<Record<string, DayUsage>> {
  const sets: DayLedgers[] = [];
  for (const { record } of slots) {
    if (under(record.transcriptPath, roots)) {
      sets.push(record.days);
    }
  }
  return dayTotals(sets);
}

// A directory set's `today` state beside its scan: its roots, and its day
// sums derived from the records.
interface DaySet {
  readonly roots: readonly string[];
  readonly sums: Kept<Readonly<Record<string, DayUsage>>>;
}

// What `today`'s lane answers: the set's roots and its day sums as they
// stand. Read through the lane, so whatever tracks the lane moves when a
// record lands, as it does for every other lane.
export interface DaySums {
  readonly roots: readonly string[];
  readonly sums: Readonly<Record<string, DayUsage>>;
}

// Bounded-concurrency fan-out for the seed: at most `limit` parses in flight.
async function mapPool<T>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<unknown>,
): Promise<void> {
  let cursor = 0;
  const worker = async (): Promise<void> => {
    // The while-guard proves the index is in range; the `!` discharges
    // noUncheckedIndexedAccess, it is not a defensive guard.
    while (cursor < items.length) {
      const item = items[cursor++]!;
      await fn(item);
    }
  };
  const width = Math.min(limit, items.length);
  await Promise.all(Array.from({ length: width }, worker));
}

// A slot's answer, stored in the turn it lands.
function answer<T>(box: IObservableValue<T>, value: T): void {
  runInAction(() => box.set(value));
}

export class SessionUsageStore {
  // No count cap: `today` is a fold over every record, so a cap smaller than
  // the day's sessions would drop work from it unseen. A record is a few
  // scalars per file and retained day, and `sweepStale` bounds the map to the
  // sessions seen within `staleAgeMs` plus those holding work done today.
  // Observable, shallowly: a slot replaced is the change the day sums read.
  private readonly sessions = observable.map<SessionId, SessionSlot>(
    undefined,
    {
      deep: false,
    },
  );
  // [LAW:one-source-of-truth] Coalesces concurrent MISSES for the same
  // (session, observed stamp) onto one parse; cleared on settle (a coalescer,
  // not a cache — the records map IS the cache).
  private readonly flight = new SingleFlight();
  // [LAW:single-enforcer] The one owner of when a directory set is scanned:
  // its first read is the seed, and its period, which runs only while a home
  // holds the set, is the rescan. Keyed by the directories themselves, so a
  // default that resolves to one directory shares a scan with that directory
  // named outright. Its answer is `today`'s, a failed scan included.
  private readonly scans: KeyedSource<TodayTarget, Scanned>;
  // Each directory set's day sums, derived from the records, kept for the
  // store's life: there are as few as the Claude Code directories rendered
  // from, and each reads only this store's own map.
  private readonly daySets = new Map<string, DaySet>();
  // [LAW:no-ambient-temporal-coupling] Explicit owner of observe/commit ordering
  // for the speed sample. Concurrent renders observing the SAME transcript state
  // (key = `${sessionId}:${mtime}`) share ONE observation and commit the baseline
  // exactly once — so they return the same prev+cur and render identical,
  // deterministic throughput instead of the second clobbering the first.
  private readonly speedFlight = new SingleFlight();
  // [LAW:single-enforcer] A refresh of a session is one unit of work per
  // (session, observed stamp): the lanes that read the record (session,
  // speed) share it, so it records and logs once.
  private readonly refreshFlight = new SingleFlight();
  private readonly staleAgeMs: number;
  private readonly calendar: ZonedCalendar;
  // The machine the store reads: where transcripts live.
  private readonly host: Host;
  private readonly prices: Prices;
  private readonly log: DaemonLogger;
  private readonly refreshTally: IngestTally = { hits: 0, misses: 0 };
  // The session record's refresh, which its transcript lanes make; a
  // rescan's reads are its `today` scan's.
  private readonly usage: Refreshes<RefreshTrigger>;
  private sweeps = 0;
  private landings = 0;
  private readonly stopSweep: () => void;
  private closed = false;
  private readonly clock: Pick<
    Timekeeper,
    "now" | "monotonic" | "after" | "every" | "detach"
  >;
  private readonly windows: TranscriptWindows;

  constructor(opts: {
    timeZone: string;
    host: Host;
    // The daemon's forward reads, shared with the session's other folds.
    windows: TranscriptWindows;
    // What an entry without a cost is priced by.
    prices: Prices;
    // [LAW:effects-at-boundaries] The daemon's clock: the sweep and the scans'
    // periods, and the instants the store stamps, ages and cuts off by.
    clock: Pick<Timekeeper, "now" | "monotonic" | "after" | "every" | "detach">;
    staleAgeMs?: number;
    rescan?: Every;
    // [LAW:single-enforcer] One injection point, as on GitDataProvider: the
    // daemon passes its log; every other consumer keeps the debug-routed
    // default and never writes daemon.log.
    logger?: DaemonLogger;
    ledger: RefreshLedger;
  }) {
    this.calendar = calendarIn(opts.timeZone);
    this.host = opts.host;
    this.windows = opts.windows;
    this.prices = opts.prices;
    this.clock = opts.clock;
    this.log = opts.logger ?? quietLogger;
    this.usage = opts.ledger.declare<RefreshTrigger>({
      name: "usage",
      scope: "session",
      refresh: ["first", "period", "change"],
      lines: [],
    });
    this.staleAgeMs = opts.staleAgeMs ?? DEFAULT_STALE_AGE_MS;
    this.scans = new KeyedSource({
      name: "today",
      scope: "configDir",
      keyOf: (target) => target.key,
      fields: (target) => `dirs=${valueOf(target.label)}`,
      read: (target) => this.scan(target),
      every: () => opts.rescan ?? DEFAULT_RESCAN,
      watch: NO_WATCH,
      maxEntries: MAX_UNREFERENCED_SCANS,
      lines: REFRESH_TRIGGERS,
      ledger: opts.ledger,
      clock: this.clock,
    });
    this.stopSweep = this.clock.every(
      "usage sweep",
      SWEEP_INTERVAL_MS,
      () => this.sweepStale(),
      { unref: true },
    );
  }

  getStats(): {
    size: number;
    hits: number;
    misses: number;
    sweeps: number;
  } {
    return {
      size: this.sessions.size,
      hits: this.refreshTally.hits,
      misses: this.refreshTally.misses,
      sweeps: this.sweeps,
    };
  }

  // The scans as a source: the directory sets kept, those a home references, the
  // seeds (`first`) and rescans (`period`), and how many failed.
  scanStats(): KeyedSourceStats {
    return this.scans.stats();
  }

  // [LAW:no-ambient-temporal-coupling] One refresh of a session, as a value:
  // its session and speed lanes read the one ingest it starts, whichever asks
  // first and whenever the other lands, so it reads, records and logs once.
  // `by` is what asked for it (src/daemon/cache/transcript-lanes.ts).
  refresh(
    sessionId: SessionId,
    transcript: TranscriptRef,
    by: RefreshTrigger,
  ): SessionLanes {
    const stamp = statVersion(transcript.path);
    const refresh: SessionRefresh = {
      stamp,
      record: this.refreshed(sessionId, transcript, stamp, by),
    };
    return {
      // [LAW:no-silent-failure] A failed transcript parse flows out as
      // `failed`; an unknown or empty session is the empty record, whose
      // totals read all null and the payload drops one by one, so the hook's
      // cost still lands over a session with no record.
      usage: async () => {
        const record = await refresh.record;
        return record.kind === "ok" ? ok(usageFrom(record.value.sums)) : record;
      },
      speed: (nowMs) => this.observed(sessionId, refresh, nowMs),
    };
  }

  // The `session` projection as the session's last refresh left it, for a
  // draw: no I/O, no fold. A session no refresh has answered (or one the sweep
  // dropped) is not answered yet; one whose refresh found no transcript is the
  // empty record its refresh answers for it.
  usageOf(sessionId: SessionId): Reading<TranscriptUsage> {
    const slot = this.sessions.get(sessionId);
    if (slot === undefined) return PENDING;
    const failure = slot.failure.get();
    if (failure !== null) return failed(failure, "read");
    return ok(usageFrom(slot.record.sums));
  }

  // A refresh's ingest of its session, whose outcome the session's slot keeps
  // for the draws until the next one.
  private refreshed(
    sessionId: SessionId,
    transcript: TranscriptRef,
    stamp: Stamp | undefined,
    by: RefreshTrigger,
  ): Promise<Ingested> {
    return this.refreshFlight.run(`${sessionId}:${stamp}`, async () => {
      // [LAW:no-ambient-temporal-coupling] This refresh's own tally, so
      // whether IT read is its own fact, never another session's refresh
      // landing in the same await.
      const tally: IngestTally = { hits: 0, misses: 0 };
      const startedAt = this.clock.monotonic();
      const record = await this.ingest(sessionId, transcript, tally, stamp);
      this.refreshTally.hits += tally.hits;
      this.refreshTally.misses += tally.misses;
      if (tally.misses > 0) {
        this.usage.recorded(
          `sid=${valueOf(sessionId)}`,
          by,
          record,
          elapsedMs(this.clock, startedAt),
        );
      }
      // The session's slot records that its refresh answered — a failure
      // kept so the draws until the next refresh show it.
      answer(
        this.hold(sessionId).failure,
        record.kind === "failed" ? record.reason : null,
      );
      return record;
    });
  }

  // The `today` projection, which declareToday and daysOutside below answer
  // together: the cross-session sum of every record's today bucket.
  // [LAW:no-silent-failure] A failed scan or a failed active-session ingest
  // makes the whole projection `failed` — a total silently missing today's
  // main work would be a confident wrong number, worse than a loud gap.
  //
  // The target is the rendering session's agent's transcript tree, under the
  // data directory its environment named, and the sum is that session plus
  // every session whose transcript lives in THAT tree — the daemon's own env
  // names none.
  // [LAW:no-ambient-temporal-coupling] Whose `today` a record is in is read
  // off where its transcript lives: a sum over every directory seen so far, or
  // over the sessions that had asked, would move with which other sessions
  // happened to have rendered.

  // [LAW:single-enforcer] A session's declaration of `today` (declareLanes in
  // src/renderer/render-payload.ts): the directory set's scans, referenced, so a set
  // no scan has answered starts its first one now — before the request or the
  // frame that reads it. The lane answers the set's day sums once a scan has
  // answered; which day of them is the draw's (`projectToday`).
  declareToday(references: References, target: TodayTarget): Lane<DaySums> {
    // [LAW:single-enforcer] A closed store builds no day set: a set built
    // after close is one close never releases.
    if (this.closed) return settledLane(failed("usage store closed", "read"));
    const scans = this.scans.declare(references, target);
    const set = this.daySet(target);
    return {
      current: () => {
        const scan = scans.current();
        return scan.kind === "ok"
          ? ok({ roots: set.roots, sums: set.sums.read() })
          : scan;
      },
    };
  }

  // The rendering session's own days the set's sums do not hold, as the
  // records stand, for the `today` fact: no I/O, no fold. A record under the
  // set's roots is in its sums already, so it has none beyond them.
  // [LAW:no-silent-failure] The session's last ingest failing is this read
  // failing, so the fact fails with it and the draw shows a gap, never a total
  // silently missing the session's own work.
  daysOutside(
    sessionId: SessionId,
    roots: readonly string[],
  ): Ok<Readonly<Record<string, DayUsage>>> | Failed {
    const slot = this.sessions.get(sessionId);
    if (slot === undefined) return ok({});
    const failure = slot.failure.get();
    if (failure !== null) return failed(failure, "read");
    const { record } = slot;
    return ok(
      under(record.transcriptPath, roots) ? {} : dayTotals([record.days]),
    );
  }

  // A refresh's speed sample, over its one ingest of the session: its current
  // cumulative counts and whether its turn is open, added to the session's
  // ring — taken only at a stamp no sample was taken at, so a period over an
  // unchanged transcript keeps the observation standing. [LAW:no-silent-failure] A failed transcript parse flows out
  // as `failed` (the boundary logs it and the segment reads "—"); an unknown
  // session yields a zero-count sample, so a first-ever render establishes a
  // baseline without fabricating a rate. `nowMs` is the caller's single-enforcer
  // clock instant — the store never reads the clock for tok/s timing itself.
  private async observed(
    sessionId: SessionId,
    refresh: SessionRefresh,
    nowMs: number,
  ): Promise<Outcome<SpeedObservation>> {
    // [LAW:no-ambient-temporal-coupling] Key the observation by the same
    // (session, stamp) tuple ingest uses, so concurrent refreshes at one
    // transcript state coalesce onto a single sample, with the flight as the
    // sole owner of ordering. A distinct stamp is a genuinely new sample and
    // gets its own key.
    const { stamp, record: refreshed } = refresh;
    return this.speedFlight.run(`${sessionId}:${stamp}`, async () => {
      const record = await refreshed;
      if (record.kind === "failed") {
        answer(this.hold(sessionId).speed, record);
        return record;
      }
      const slot = this.hold(sessionId);
      const standing = slot.speed.get();
      if (slot.sampledAt === stamp && standing?.kind === "ok") return standing;
      const cur = speedSampleOf(record.value, nowMs);
      const { ring } = slot;
      // [LAW:no-ambient-temporal-coupling] Observation time (atMs, the
      // refresh's clock) owns ring order — NOT ingest-completion order. Two
      // concurrent observes with different stamps don't coalesce in
      // speedFlight and each awaits ingest before this mutation, so a plain
      // append would record samples in whichever-ingest-settled-first order
      // and invert oldest→newest. The post-insert sort by atMs makes the ring's
      // order independent of completion order. (insert→sort is synchronous
      // after the await, so each resumed continuation mutates atomically — no
      // lost update.)
      ring.push(cur);
      ring.sort((a, b) => a.atMs - b.atMs);
      // Drop oldest (smallest atMs ⇒ ring[0]) beyond the cap — a tail window,
      // not an archive.
      if (ring.length > SPEED_RING_CAPACITY) ring.shift();
      // The stamp of the newest sample, so an older observation settling last
      // does not make a read at the newest stamp sample it again.
      if (ring.at(-1) === cur) slot.sampledAt = stamp;
      const observed = ok({ samples: [...ring] });
      answer(slot.speed, observed);
      return observed;
    });
  }

  // The session's speed as its last refresh observed it, for a draw: a frame
  // takes no sample, so how often the bar is drawn moves no rate.
  speedOf(sessionId: SessionId): Reading<SpeedObservation> {
    return this.sessions.get(sessionId)?.speed.get() ?? PENDING;
  }

  // stamp-gated, coalesced re-parse of ONE session. `ok` is its record,
  // `absent` is a session with no transcript to read, `failed` is a
  // transcript that exists but couldn't be parsed — NOT cached (only ok
  // records are stored; the next render retries, same rule as the git
  // cache). This is the single write-path of a slot's record.
  private async ingest(
    sessionId: SessionId,
    transcript: TranscriptRef,
    tally: IngestTally,
    // The transcript's stamp as the caller observed it.
    stamp: Stamp | undefined,
  ): Promise<Ingested> {
    const existing = this.see(sessionId)?.record ?? emptyRecord();
    // A record whose main transcript was never read has no stamp to match, and
    // no stamp (`undefined`) matches none.
    if (existing.transcriptStamp === stamp) {
      tally.hits++;
      return ok(existing);
    }
    // No path to read fresh content — preserve the last-known record rather
    // than blank it. (The session will refresh when its transcript reappears.)
    if (transcript.path === "") return ok(existing);

    tally.misses++;
    // [LAW:no-ambient-temporal-coupling] The flight thunk snapshots the prior
    // record when it RUNS (first caller); coalesced callers share that one
    // refold. Two concurrent DIFFERENT-stamp refolds — a render and a rescan,
    // say — each read the same prior, and the commit below is a compare-and-set
    // on it: the first to land replaces the prior, and the other folds again
    // over what landed (below), so neither caller's fold is lost and a request
    // that lands second still stores its newer stamp. So the stored record only ever
    // advances — `today` never steps back to a shorter fold — and since
    // `refold` writes the byte cursor and the fold as ONE pair
    // covering exactly [0, cursor), the next refold folds each byte once.
    // `foldFile` returns a fresh FileFold without mutating its input, so the shared
    // prior can't corrupt. Pinned by the concurrency test in
    // test/integration/transcript-incremental.test.ts.
    // [LAW:no-silent-failure] ingest MUST stay total — every caller reads
    // `.kind`, so a rejected promise from the refold (a throw inside its
    // reads or its fold) would escape the Outcome contract entirely; any
    // throw maps to `failed`.
    let refolded: { prior: number; outcome: Ok<Refolded> | Failed };
    try {
      refolded = await this.flight.run(`${sessionId}:${stamp}`, async () => {
        const slot = this.sessions.get(sessionId);
        return {
          prior: slot?.landed ?? 0,
          outcome: await this.refold(
            sessionId,
            transcript,
            slot?.record ?? emptyRecord(),
          ),
        };
      });
    } catch (error) {
      return failed(
        `usage refold (${sessionId}): ${error instanceof Error ? error.message : String(error)}`,
        "read",
      );
    }
    const { prior, outcome } = refolded;
    if (outcome.kind === "failed") return outcome;
    const { mainStamp, ...folded } = outcome.value;
    const record: SessionRecord = {
      ...folded,
      transcriptStamp: mainStamp,
      transcriptPath: transcript.path,
    };
    // Store only over the landing this fold started from. Landings count up
    // across the store, so a slot swept mid-flight (and any made since) counts
    // below it: a sweep is a change too, and its slot is not brought back.
    const landed = this.sessions.get(sessionId)?.landed ?? 0;
    if (landed === prior) {
      this.stored(sessionId, record);
      return ok(record);
    }
    if (landed < prior) return ok(record);
    // [LAW:no-ambient-temporal-coupling] Another fold landed first — a
    // rescan's at an older stamp, say. Fold again over it at this stamp, so
    // the newer fold is never the one dropped: an incremental read of what
    // lies past it, or a hit when it already covers this stamp. Each retry
    // starts from what landed, so the stored record only advances.
    // The refresh counted its miss once; the retry counts nothing more.
    return this.ingest(sessionId, transcript, { hits: 0, misses: 0 }, stamp);
  }

  // [LAW:single-enforcer] The one write of a slot's record: the slot is
  // replaced in the observable map, which is the change the day sums derive
  // from, and the losses logged are those the landing record adds over the
  // one it replaces, whatever number of refolds raced to produce it.
  private stored(sessionId: SessionId, record: SessionRecord): void {
    const slot = this.hold(sessionId);
    for (const line of lossLines(slot.record, record)) this.log("warn", line);
    const landed = ++this.landings;
    runInAction(() =>
      this.sessions.set(sessionId, { ...slot, record, landed }),
    );
  }

  // The one write of `lastSeenAt`: the session's slot, refreshed as seen, or
  // undefined while the store holds nothing for it — asking stores nothing.
  private see(sessionId: SessionId): SessionSlot | undefined {
    const slot = this.sessions.get(sessionId);
    if (slot) slot.lastSeenAt = this.clock.now();
    return slot;
  }

  // The slot something is about to be stored in, created on the first store.
  private hold(sessionId: SessionId): SessionSlot {
    const seen = this.see(sessionId);
    if (seen) return seen;
    const slot: SessionSlot = {
      lastSeenAt: this.clock.now(),
      record: emptyRecord(),
      landed: 0,
      ring: [],
      sampledAt: null,
      failure: observable.box<string | null>(null),
      speed: observable.box<Outcome<SpeedObservation> | undefined>(undefined, {
        deep: false,
      }),
    };
    runInAction(() => this.sessions.set(sessionId, slot));
    return slot;
  }

  // A directory set's day sums, derived on first ask and kept with the store.
  private daySet(target: TodayTarget): DaySet {
    const key = target.key;
    const known = this.daySets.get(key);
    if (known !== undefined) return known;
    const roots = target.roots;
    const set: DaySet = {
      roots,
      sums: new Kept(`today over ${target.label}`, () =>
        daySumsOver(this.sessions.values(), roots),
      ),
    };
    this.daySets.set(key, set);
    return set;
  }

  // [LAW:dataflow-not-control-flow] Re-fold ONLY the bytes appended since the
  // prior record — the transcript (and each agent sidechain) is append-only, so
  // per-render work is O(new bytes), not O(file). The whole-file case (cold
  // record, or a first-ever read) is the same path with an empty prior: the
  // reader yields the whole file from offset 0. A `failed` read of any file,
  // or of the sidechains' directory or a new sidechain's first line, fails the
  // fold (the boundary logs it), so nothing short is stored and the next
  // render retries.
  private async refold(
    sessionId: SessionId,
    { path: transcriptPath, format }: TranscriptRef,
    prior: SessionRecord,
  ): Promise<Ok<Refolded> | Failed> {
    // [LAW:effects-at-boundaries] A refold shares one table across its files
    // and windows, and asks only if a usage entry needs a calculated cost.
    let table: Promise<PriceTable> | undefined;
    const prices = () => (table ??= this.prices.table());
    const keep = this.calendar.dayKey(
      new Date(this.calendar.previousMidnight(this.clock.now())),
    );
    const foldOf = (filePath: string) =>
      foldAppended(
        this.windows,
        { path: filePath, format },
        prior.files.get(filePath),
        EMPTY_FILE_FOLD,
        (state, entries) =>
          foldFile(state, entries, prices, keep, this.calendar),
      );
    // File set for this fold: the main transcript plus the session's current
    // agent sidechains. Files no longer in the set (a removed sidechain) drop
    // out of `newFiles`, so a rewritten/renamed file cannot linger in the merge.
    // Pass the prior file set so already-verified agent sidechains skip their
    // first-line re-read — per-render agent discovery is O(new sidechains).
    // [LAW:dataflow-not-control-flow] The main transcript's fold needs
    // nothing from the listing, so the two run at once, and the main fold
    // starts with the session's other folds, sharing their windows' reads and
    // parses. Every file is then taken in one order, the main one first.
    const [main, found] = await Promise.all([
      foldOf(transcriptPath),
      findAgentTranscripts(
        this.windows,
        sessionId,
        dirname(transcriptPath),
        format,
        new Set(prior.files.keys()),
      ),
    ]);
    if (found.kind === "failed") return found;
    const agents = found.value;
    for (const line of longLineLog(agents.longLines)) this.log("info", line);
    const newFiles = new Map<string, Folded<FileFold>>();
    let mainStamp: Stamp | null = null;
    // [LAW:no-ambient-temporal-coupling] What each file is when it reads
    // absent. The main transcript with no bytes yet keeps its prior fold, and
    // its absence leaves mainStamp empty, so the next render's stamp gate
    // re-attempts rather than caching an empty read. A sidechain gone is out
    // of the session whether it went before the listing or after it.
    const files = [
      {
        path: transcriptPath,
        keptIfAbsent: prior.files.get(transcriptPath),
        folded: () => Promise.resolve(main),
      },
      ...agents.paths.map((path) => ({
        path,
        keptIfAbsent: undefined,
        folded: () => foldOf(path),
      })),
    ];
    for (const { path: filePath, keptIfAbsent, folded: folding } of files) {
      const read = await folding();
      if (read.kind === "failed") return read;
      if (read.kind === "absent") {
        if (keptIfAbsent) newFiles.set(filePath, keptIfAbsent);
        continue;
      }
      const { folded, longLines } = read.value;
      for (const line of longLineLog(longLines)) this.log("info", line);
      newFiles.set(filePath, folded);
      if (filePath === transcriptPath) mainStamp = folded.cursor.stamp;
    }
    return ok({
      files: newFiles,
      unowned: agents.unowned,
      ...mergeFolds(newFiles),
      mainStamp,
      turnOpen: foldAt(newFiles, transcriptPath).turnOpen,
    });
  }

  // The one whole-tree scan of a directory set — its seed, or a rescan:
  // ingest every session whose transcript was touched recently enough to hold
  // a today entry. A rescan is the same scan over warm records, so it costs a
  // stat per transcript plus the bytes appended since the last one.
  // [LAW:no-silent-failure] A scan that throws, or that could not read a
  // session it found, answers as failed, which is `today`'s failure until a
  // scan lands — never a sum silently missing the sessions it did not reach.
  // Only a file or directory gone between the listing and its read (ENOENT) is
  // absence.
  private async scan(target: TodayTarget): Promise<Outcome<Scanned>> {
    try {
      const cutoff = this.calendar.previousMidnight(this.clock.now());
      const candidates: Array<{
        sessionId: SessionId;
        path: string;
        stamp: Stamp;
      }> = [];

      // [LAW:dataflow-not-control-flow] The agent lists where its
      // transcripts are; the stat, the day's cutoff and the session-id
      // checkpoint are this one walk's, for every agent.
      const listed = await target.transcripts(TRANSCRIPT_LISTING);
      for (const item of listed) {
        const st = await unlessGone(gatedStat(item.path, { bigint: true }));
        if (st === undefined || Number(st.mtimeMs) < cutoff) continue;
        // [LAW:parse-dont-validate] A transcript's name is the session id it
        // holds; a name the checkpoint refuses is reported and not read.
        const id = parseSessionId(item.rawSessionId);
        if (!id.ok) {
          this.log(
            "warn",
            `usageStore scan: transcript ${JSON.stringify(item.rawSessionId)} names no session: session id ${id.problem}`,
          );
          continue;
        }
        candidates.push({
          sessionId: id.id,
          path: item.path,
          stamp: transcriptVersion(st),
        });
      }

      // [LAW:no-silent-failure] The scan is its own effect edge (its period's,
      // no render boundary to carry each outcome to), so each session it could
      // not read is logged here, and the first answers for them all.
      const failures: string[] = [];
      const tally: IngestTally = { hits: 0, misses: 0 };
      await mapPool(candidates, SEED_CONCURRENCY, async (c) => {
        const outcome = await this.ingest(
          c.sessionId,
          { path: c.path, format: target.format },
          tally,
          c.stamp,
        );
        if (outcome.kind === "failed") {
          failures.push(outcome.reason);
          this.log("warn", `usageStore scan: ${outcome.reason}`);
        }
      });
      // [LAW:nothing-unseen] `read` is how many of the sessions the scan had to
      // read: over warm records, the ones that changed since the last scan. Its
      // trigger and duration are the source's refresh event.
      this.log(
        "info",
        `usageStore scan dirs=${valueOf(target.label)} sessions=${candidates.length} read=${tally.misses} failed=${failures.length}`,
      );
      if (failures.length > 0) {
        return failed(
          `usage scan: ${failures.length} of ${candidates.length} sessions could not be read — ${failures[0]}`,
          "read",
        );
      }
      return ok({ sessions: candidates.length, read: tally.misses });
    } catch (error) {
      return failed(
        `usage scan: ${error instanceof Error ? error.message : String(error)}`,
        "read",
      );
    }
  }

  // Public for tests; called periodically from the timer. Drops what nothing
  // reads any more: a session unseen for `staleAgeMs` holding no bucket for
  // today. A stale record holding one is `held`, since `today` sums it — a
  // session whose transcript the scans have stopped visiting is seen no more,
  // and a day can run past `staleAgeMs` (a 25-hour DST day).
  // [LAW:one-source-of-truth] Today is the day of the sweep's own `now`: the
  // wall clock a frame's instant and the scan's cutoff read too.
  sweepStale(): number {
    const now = this.clock.now();
    const today = this.calendar.dayKey(new Date(now));
    let dropped = 0;
    let held = 0;
    // Slots dropped holding no record: a session seen only before its
    // transcript had bytes, or with no transcript path at all.
    let noRecord = 0;
    // One action: the day sums see the sweep as one change.
    runInAction(() => {
      for (const [sid, { lastSeenAt, record }] of [...this.sessions]) {
        if (now - lastSeenAt <= this.staleAgeMs) continue;
        if (record.days.has(today)) {
          held++;
          continue;
        }
        this.sessions.delete(sid);
        dropped++;
        if (record.transcriptPath === null) noRecord++;
      }
    });
    if (dropped > 0) this.sweeps++;
    // [LAW:nothing-unseen] A sweep that held records for `today` says so.
    if (dropped > 0 || held > 0) {
      this.log(
        "info",
        `usageStore sweep dropped=${dropped} noRecord=${noRecord} held=${held}`,
      );
    }
    return dropped;
  }

  close(): void {
    this.closed = true;
    this.stopSweep();
    this.scans.close();
    runInAction(() => {
      for (const { sums } of this.daySets.values()) sums.release();
      this.sessions.clear();
    });
    this.daySets.clear();
  }
}
