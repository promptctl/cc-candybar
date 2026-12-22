import path from "node:path";
import {
  readEffectiveGitDir,
  type CheckoutReads,
} from "../../utils/git-root.js";
import { oncePerPath } from "../../utils/once-per-path.js";
import {
  gitInfoFailures,
  type GitInfo,
  type GitRead,
  type PullRequest,
} from "../../segments/git";
import type { FileEvents } from "./file-events.js";
import { GIT_OPERATIONS, type GitService } from "./git-service";
import {
  ABSENT,
  PENDING,
  failed,
  ok,
  type Outcome,
  type Reading,
} from "../../utils/outcome";
import { quietLogger } from "../../utils/logger";
import { valueOf as logfmtValue } from "../../utils/logfmt";
import type {
  RefreshLedger,
  RefreshTrigger,
  Refreshes,
} from "../../utils/refresh-ledger";
import type { WatcherRegistry } from "./watchers";
import {
  specOf,
  type WatchReference,
  type WatchMove,
  type WatchSpec,
} from "../foundations/watch-targets";
import { elapsedMs, type Monotonic, type Timekeeper } from "../../time";
import { TrailingEdge } from "../../utils/trailing-edge";
import { Limiter } from "../../utils/limiter";
import { Period, backedOffMs, type Every } from "../../utils/period";
import {
  answerPending,
  currentOf,
  renew,
  settle,
  settledLane,
  unread,
  type Lane,
  type Readable,
} from "../../utils/reading";
import {
  forKey,
  type CommandReferences,
  type References,
  type Release,
} from "../../utils/references";
import type { GitCacheStats } from "../foundations/stats-snapshot";

// Logger callable for cache refresh / eviction events.
// Daemon passes its log so these land in daemon.log at the right level for
// ops/debugging; a test constructing the provider alone takes the default
// debug-routed logger, which touches no daemon log file.
// [LAW:no-defensive-null-guards] Default is non-null; injection replaces
// the implementation, never adds a "no logger" mode.
export type GitProviderLogger = (
  level: "info" | "warn" | "error",
  message: string,
) => void;

// [LAW:one-source-of-truth] One provider for git data in the daemon, and the
// one owner that schedules every read of it (brandon-unfiled-3248.8ro6, step
// 1). A read never fetches a repo the cache has read before: it takes the
// value stored, and the stored value is refreshed by exactly two triggers —
// the repo's watch, and one period over the repos something references. A home
// declares what it reads (`declare`) and reads the lane it was handed; every
// lane of a repo shares one state (keyed by the *effective git directory*),
// one watch, and one launch category ("git").
//
// [LAW:one-source-of-truth] The repo key derives from `resolveEffectiveGitDir`,
// which returns the exact directory the shell-runner will run git in (taking
// `projectDir` and worktree-ness into account). Keying off only
// `findGitRoot(workingDir)` would cache repo B's data under repo A's key
// whenever `projectDir` overrides workingDir's repo.

// The short period covers a checkout with no working-tree event stream.
// A healthy stream needs only a backstop for missed events.
export const GIT_PERIOD_MS = 30_000;
export const GIT_RECOVERY_MS = 5 * 60_000;
// How long "which repo is this directory in" is believed. Not a source: an
// answer about the directory, re-asked by the first read after it expires, so
// `git init` in a directory the bar has seen is visible within one window.
const RESOLUTION_TTL_MS = 30_000;
const DEFAULT_MAX_REPOS = 64;
// The one key of a repo's own refresh loop.
const PASS = "pass";

// [LAW:decomposition] The forge PR lookup is a network resource with its own
// lifecycle: it changes ~twice in a PR's life and the watch on `.git` says
// nothing about remote PR state. So it has its OWN period, chosen by the last
// lookup's outcome — a `failed` lookup is retried sooner, so a transient forge
// outage is not pinned to the bar for the full ok-period — and its own key (the
// branch and the remote), so a branch switch or a re-pointed origin is a fresh
// lookup, never the old branch's answer.
export const PR_PERIOD: Every = { okMs: 5 * 60_000, failedMs: 45_000 };
// A key whose lookups keep failing (the forge down, the CLI logged out) is
// retried at a doubling interval from `failedMs` up to the ok period, so an
// outage costs one lookup per ok period at most, and the first success
// returns the key to its ok period.
const PR_BACKOFF_CEILING_MS = PR_PERIOD.okMs;
// How many forge lookups may be out at once across every repo: each is a
// network call, and a daemon referencing many repos would
// otherwise start one per repo in the same turn.
const DEFAULT_PR_LOOKUPS = 2;
// How many of a repo's PR keys keep their latest answer: the branches a user
// switches between, each answered from its own last lookup on the way back.
const PR_KEYS_KEPT = 16;

// A repo's one read. [LAW:no-ambient-temporal-coupling] `missed` says a
// change on the repo went by while nothing referenced it, so its next reader reads
// it at once while taking the value stored (cmt-2bc3832b,
// brandon-unfiled-3248.8ro6).
interface GitValue extends Readable<GitRead> {
  missed: boolean;
}

// [LAW:types-are-the-program] Where the PR's key stands. A key is the branch
// and remote the reading answers for, moved only by a git pass, which reads
// the remote beside the value it pairs with. `unkeyed`: no pass has read a
// branch to key it by. `owed`: the key is not known to answer what its reader
// reads — it moved while nothing referenced the repo, or a reference reads it
// beside a value a change went by. It is pending, its period stopped, and a
// lookup landing then is kept in `seen` alone, so it never answers for
// another branch; the pass the reference queues keys it beside that value,
// from `seen` when the key did not move. `current`: the key answers.
type PrKey =
  | { readonly kind: "unkeyed" }
  | { readonly kind: "owed"; readonly key: string }
  | { readonly kind: "current"; readonly key: string };

// The branch's PR. `seen` keeps the latest answer of each key looked up, so a
// branch switched back to is answered from its own key's last lookup — never
// another key's — and its period resumes where that lookup left off. Its
// period runs while the repo is referenced and its key is current.
interface PrSource extends Readable<PullRequest> {
  readonly period: Period;
  readonly seen: Map<string, PrAnswer>;
  keyed: PrKey;
  target: { branch: string | number; remote: Outcome<string> };
  // The keys whose lookups are out, which a read of the same key shares.
  readonly inFlight: Set<string>;
}

interface PrAnswer {
  readonly outcome: Outcome<PullRequest>;
  readonly at: Monotonic;
  // Lookups of this key that have failed in a row, this one included; zero
  // for an answer that did not fail.
  readonly failures: number;
}

function prPeriodOf({ failures }: PrAnswer): number {
  return backedOffMs(PR_PERIOD, failures, PR_BACKOFF_CEILING_MS);
}

// What a pass did to the PR's key, for its refresh event: the same key, a key
// answered from its own last lookup, or a key looked up. `owed` is a key that
// moved while nothing referenced the repo, keyed once something does; `unkeyed` a
// pass that read no branch to key it by.
type PrMove = "kept" | "recalled" | "looked-up" | "owed" | "unkeyed";

// What asked for a pass, beside the period: a watch fire, the repo's first
// ask, a reader of a value a change went by, or a reference's return to a PR whose
// key is owed. A pass none of these asked for is the period's.
type PassReason = "watch" | "first" | "resume" | "owed";

// [LAW:one-source-of-truth] A pass's trigger in the ledger's vocabulary: the
// repo's first ask makes it a first read, else a watch or a reference's return
// makes it a change, else its period started it. Which reasons it answered
// stay on its event (`asked=`).
function triggerOf(
  asked: readonly PassReason[],
): Extract<RefreshTrigger, "first" | "period" | "change"> {
  if (asked.includes("first")) return "first";
  return asked.length === 0 ? "period" : "change";
}

// [LAW:types-are-the-program] One repo the cache knows. The watch lives as long
// as the state and the directories it bound do — closing and reopening it per
// value leaked native memory on macOS (brandon-unfiled-3248.576q;
// src/daemon/cache/watchers.ts), and a pass rebinds it only when its paths
// name other directories. Its one use is `references`, the references homes' reads
// take on it, which run the periods and keep it from eviction. A change on a
// repo nothing references reads nothing; it marks the value missed, so its next
// read reads at once.
interface RepoState {
  readonly root: string;
  // [LAW:single-enforcer] The repo's one serialized refresh loop, owned by its
  // state so a state dropped mid-read and built again never queues on the old
  // one's loop. What a trigger does while a pass is running is decided by its
  // kind: a change (a watch fire, a reference's return) queues exactly one more
  // pass, so the last change always lands (brandon-unfiled-3248.xjma); an ask
  // (a period tick) shares the pass in flight, which already answers it.
  readonly refresh: TrailingEdge;
  // The watch the registry references for the repo, under the key `watchSpec`
  // derived when it was bound.
  watch: WatchReference;
  readonly period: Period;
  readonly value: GitValue;
  readonly pr: PrSource;
  references: number;
  // The reasons a pass was asked for since the last one began.
  readonly asked: Set<PassReason>;
  refsDuringRead?: Set<string>;
  edits?: { since: Monotonic; cancel: Release };
}

const resolutionKey = (workingDir: string, projectDir?: string) =>
  `${workingDir}|${projectDir ?? ""}`;

interface ResolutionCacheEntry {
  readonly known: Outcome<string>;
  readonly computedAt: Monotonic;
}

// [LAW:single-enforcer] What one reference keeps live: the repo, its value and its PR —
// so a home that moves to another repo takes a reference of its own, and the repo it
// left is released by the home's next declaration.
function referenceKey(root: string): string {
  return `git:${root}`;
}

// [LAW:one-source-of-truth] Git replaces HEAD and index by rename, so
// poll their names. A linked checkout has its own pair but shares refs.
// Linux pays one watch and listing per directory. Only a native recursive
// stream can afford the whole worktree and the remote refs.
function watchSpec(
  root: string,
  gitDir: string,
  commonDir: string,
  tree: boolean,
): WatchSpec {
  return specOf({
    dirs: tree
      ? [
          { path: root, recursive: true },
          { path: path.join(commonDir, "refs"), recursive: true },
        ]
      : [{ path: path.join(commonDir, "refs", "heads"), recursive: true }],
    polled: [
      path.join(gitDir, "HEAD"),
      path.join(gitDir, "index"),
      ...GIT_OPERATIONS.map(([file]) => path.join(gitDir, file)),
      path.join(commonDir, "config"),
      path.join(commonDir, "packed-refs"),
    ],
  });
}

// [LAW:dataflow-not-control-flow] Separate shared ref motion from worktree
// writes. Git can check out another branch during a read. Judge a ref
// heard then against the answer that lands, not the previous branch.
function affectsRef(name: string, read: Reading<GitRead>): boolean {
  if (read.kind !== "ok") return true;
  const { branch, upstream } = read.value;
  return (
    name === "stash" ||
    name === `heads/${branch}` ||
    (upstream.kind === "ok" &&
      (name === `remotes/${upstream.value}` ||
        name === `heads/${upstream.value}`))
  );
}

// [LAW:one-source-of-truth] The branch one pass read — never the stored one,
// which may be one the repo has since left.
function branchOf(outcome: Outcome<GitRead>): string | undefined {
  return outcome.kind === "ok" ? outcome.value.branch : undefined;
}

// What a pass met that went wrong: its read's failure, or the parts of a
// value it read that failed.
function failuresOf(outcome: Outcome<GitRead>): readonly string[] {
  switch (outcome.kind) {
    case "ok":
      return gitInfoFailures(outcome.value);
    case "failed":
      return [outcome.reason];
    case "absent":
      return [];
  }
}

// A key not known to be the branch's now: a current key becomes owed, and a
// PR no branch has keyed stays unkeyed.
const owedOf = (keyed: PrKey): PrKey =>
  keyed.kind === "current" ? { kind: "owed", key: keyed.key } : keyed;

// [LAW:single-enforcer] The one test of "current": the key that answers, or
// none while the PR is unkeyed or owed.
const currentKey = (keyed: PrKey): string | undefined =>
  keyed.kind === "current" ? keyed.key : undefined;

// [LAW:no-silent-failure] A pass that read no branch has none to key an owed
// PR by: the PR answers what the values did, so a reader waiting on it is
// answered, and it stays owed for the next pass that reads one. A key known
// current keeps its answer, and a lookup in flight lands as it would.
function unkeyedPr(pr: PrSource, failures: ReadonlySet<string>): PrMove {
  if (
    currentKey(pr.keyed) === undefined &&
    pr.reading.get().kind === "pending"
  ) {
    settle(
      pr,
      failures.size > 0 ? failed([...failures].join("; "), "read") : ABSENT,
    );
  }
  return "unkeyed";
}

// A lane's read: the value as it stands, with its PR. A pass stores a
// branch's value and moves the PR's key in one turn, so the two answer for
// the same pass.
function composed({ value, pr }: RepoState): Reading<GitInfo> {
  const info = currentOf(value);
  if (info.kind !== "ok") return info;
  return ok({ ...info.value, pullRequest: currentOf(pr) });
}

const CLOSED = failed("git cache closed", "read");

function threw(label: string): (e: unknown) => Outcome<never> {
  return (e) => failed(`${label} threw: ${String(e)}`, "read");
}

export class GitDataProvider {
  private readonly repos = new Map<string, RepoState>();
  // [LAW:one-source-of-truth] The gitDir-resolution cache, keyed by the two
  // inputs resolution reads — `workingDir|projectDir`. It answers WHICH repo
  // (if any) a directory belongs to, which `repos` cannot: a state exists only
  // once something asks for its repo. Untracked, the question is re-asked on
  // every render — a walk to the filesystem root outside a repo
  // (brandon-git-cache-y2t, -y9h) — and it coalesces concurrent resolutions
  // of one directory into one.
  private readonly resolutions = new Map<string, ResolutionCacheEntry>();
  private closed = false;
  private hits = 0;
  private misses = 0;
  private changes = 0;
  private readonly gitRefreshes: Refreshes<"first" | "period" | "change">;
  private readonly prRefreshes: Refreshes<"first" | "period">;
  private readonly inner: GitService;
  private readonly periodMs?: number;
  private readonly trees?: {
    readonly events: FileEvents;
    readonly home: string;
  };
  private readonly unsubscribe?: Release;
  private readonly maxRepos: number;
  private readonly forgeLookups: Limiter;
  private readonly watchers: WatcherRegistry;
  private readonly logger: GitProviderLogger;
  private readonly clock: Pick<
    Timekeeper,
    "monotonic" | "after" | "every" | "detach" | "failed"
  >;

  constructor(opts: {
    // [LAW:effects-at-boundaries] The daemon's clock: every period, and the
    // times the reads are stamped and timed with, and the lookups and passes
    // nothing awaits.
    clock: Pick<
      Timekeeper,
      "monotonic" | "after" | "every" | "detach" | "failed"
    >;
    periodMs?: number;
    trees?: { readonly events: FileEvents; readonly home: string };
    maxRepos?: number;
    // How many forge lookups may be out at once, across every repo.
    maxPrLookups?: number;
    inner: GitService;
    watchers: WatcherRegistry;
    // [LAW:single-enforcer] One injection point. Daemon passes its log;
    // non-daemon consumers leave the default (debug-routed, quiet
    // unless CC_CANDYBAR_DEBUG is set).
    logger?: GitProviderLogger;
    ledger: RefreshLedger;
  }) {
    this.inner = opts.inner;
    this.clock = opts.clock;
    this.periodMs = opts.periodMs;
    this.trees = opts.trees;
    this.unsubscribe = opts.trees?.events.subscribe((notice) => {
      if (notice.kind !== "period") {
        for (const root of this.repos.keys()) this.changed(root);
      }
    });
    this.maxRepos = opts.maxRepos ?? DEFAULT_MAX_REPOS;
    this.forgeLookups = new Limiter(opts.maxPrLookups ?? DEFAULT_PR_LOOKUPS);
    this.logger = opts.logger ?? quietLogger;
    const ledger = opts.ledger;
    this.gitRefreshes = ledger.declare({
      name: "git",
      scope: "repo",
      refresh: ["first", "period", "change"],
      lines: ["first", "period", "change"],
    });
    this.prRefreshes = ledger.declare({
      name: "pr",
      scope: "repo",
      refresh: ["first", "period"],
      lines: ["first", "period"],
    });
    this.watchers = opts.watchers;
  }

  getWatcherRegistry(): WatcherRegistry {
    return this.watchers;
  }

  getStats(): GitCacheStats {
    let referenced = 0;
    for (const state of this.repos.values())
      if (state.references > 0) referenced++;
    return {
      size: this.repos.size,
      referenced,
      hits: this.hits,
      misses: this.misses,
      changes: this.changes,
      watchers: this.watchers.size(),
    };
  }

  // [LAW:one-source-of-truth] Polls prepare the directory before declaring
  // the session. Other declarations (a launch or a subscription change) can
  // still establish a fresh answer while the poll is reading.
  private readonly resolving = new Map<string, Promise<Outcome<string>>>();

  private cached(key: string): Outcome<string> | undefined {
    const existing = this.resolutions.get(key);
    if (
      !existing ||
      this.clock.monotonic() - existing.computedAt >= RESOLUTION_TTL_MS
    )
      return undefined;
    this.resolutions.delete(key);
    this.resolutions.set(key, existing);
    return existing.known;
  }

  prepare(
    files: CheckoutReads,
    workingDir: string,
    projectDir?: string,
  ): Outcome<string> | Promise<Outcome<string>> {
    if (this.closed) return CLOSED;
    const key = resolutionKey(workingDir, projectDir);
    const held = this.cached(key);
    if (held) return held;
    const pending = this.resolving.get(key);
    if (pending) return pending;
    const reading = readEffectiveGitDir(workingDir, projectDir, {
      stat: oncePerPath(files.stat),
    })
      .then((known) =>
        this.closed
          ? CLOSED
          : (this.cached(key) ?? this.remember(key, workingDir, known)),
      )
      .finally(() => this.resolving.delete(key));
    this.resolving.set(key, reading);
    return reading;
  }

  private resolution(
    workingDir: string,
    projectDir: string | undefined,
  ): Outcome<string> {
    const key = resolutionKey(workingDir, projectDir);
    const held = this.cached(key);
    if (held) return held;
    // [LAW:no-silent-failure] A THROW is a bug in the resolver, which returns
    // outcomes by construction: it is answered as the failure it is, logged
    // below and believed for the window like any other.
    let known: Outcome<string>;
    try {
      known = this.inner.resolveEffectiveGitDir(workingDir, projectDir);
    } catch (e) {
      known = failed(`resolver threw: ${String(e)}`, "read");
    }
    return this.remember(key, workingDir, known);
  }

  private remember(key: string, workingDir: string, known: Outcome<string>) {
    this.resolutions.set(key, { known, computedAt: this.clock.monotonic() });
    // A failed answer is logged once, by the resolution that made it: it is
    // believed for the window, so a declaration of it never logs it again.
    if (known.kind === "failed") {
      this.logger(
        "warn",
        `git resolve failed (${workingDir}): ${known.reason}`,
      );
    }
    while (this.resolutions.size > this.maxRepos) {
      const oldest = this.resolutions.keys().next().value;
      if (oldest === undefined) break;
      this.resolutions.delete(oldest);
    }
    return known;
  }

  // [LAW:single-enforcer] The one way into a repo: a home's declaration of
  // what its draws read. `references` takes the repo, its value and its PR — referenced
  // until a declaration of the home's takes them no more, or the home is
  // disposed, which is what keeps the repo on its periods — and the lane reads
  // them as they stand, never awaited and taking nothing. A value never read
  // is pending, its first pass queued; the PR is composed from its own source,
  // pending on its own while its key is not answered, so the rest of the value
  // draws as it stands.
  //
  // [LAW:no-silent-failure] A refresh or a lookup that fails is a reading its
  // lane carries; one that throws past that is its clock task's, which every
  // bar shows. So its caller reports none. A declaration that THROWS is a bug
  // neither saw, reported by the view's declaration (declareLanes).
  declare(
    commands: CommandReferences,
    workingDir: string,
    projectDir?: string,
    prepared?: Outcome<string>,
  ): Lane<GitInfo> {
    if (this.closed) return settledLane(CLOSED);
    // [LAW:no-ambient-temporal-coupling] A poll owns the answer it read.
    // Its cache entry can expire while the display lookup is still pending.
    const dir = prepared ?? this.resolution(workingDir, projectDir);
    if (dir.kind !== "ok") return settledLane(dir);
    // A first draw can show a shared repo and its PR. Taking a reference
    // here would also queue any reads owed since the last watch event.
    const references = forKey(commands, referenceKey(dir.value));
    if (references === "cached") {
      const cached = this.repos.get(dir.value);
      return {
        current: () =>
          cached && !cached.value.missed ? composed(cached) : PENDING,
      };
    }
    const state = this.ask(dir.value, references);
    // A declaration finding the value stored is a hit; one that must wait
    // for its first read is a miss. A lane's reads count nothing: a frame
    // reads at its own rate.
    if (state.value.reading.get().kind === "pending") this.misses++;
    else this.hits++;
    return { current: () => composed(state) };
  }

  // A watch's window, whatever it says: the repo changed since any read in
  // flight began.
  changed(root: string): void {
    const state = this.repos.get(root);
    if (!state) return;
    this.changes++;
    if (state.references === 0) {
      state.value.missed = true;
      return;
    }
    this.changedPass(state, "watch");
  }

  // LRU touch: re-inserting moves the repo to the newest end. A state the
  // cache has dropped is not put back.
  private touch(state: RepoState): void {
    if (this.repos.get(state.root) !== state) return;
    this.repos.delete(state.root);
    this.repos.set(state.root, state);
  }

  // A repo's state, built pending on its first ask: its value is unread and
  // its PR has no key until the first pass reads the branch it pairs with
  // ([LAW:single-enforcer] a key is set only by a pass; a reference only
  // marks the one it has owed).
  private built(root: string): RepoState {
    const pr: PrSource = {
      // The period runs only while the key is current (`updatePeriods`).
      period: new Period(
        `PR lookup ${root}`,
        () => {
          const key = currentKey(pr.keyed);
          return key === undefined
            ? undefined
            : this.readPr(state, pr, key, "period");
        },
        this.clock,
      ),
      seen: new Map(),
      // Its key is the first pass's to set.
      keyed: { kind: "unkeyed" },
      target: { branch: "", remote: ABSENT },
      reading: unread(),
      inFlight: new Set(),
    };
    // [LAW:one-source-of-truth] A repo's refresh is one task, whether its
    // period ticked or a change triggered it, so its failures are one error.
    const refreshTask = `git refresh ${root}`;
    const state: RepoState = {
      root,
      refresh: new TrailingEdge(this.clock, () => refreshTask),
      watch: this.followWatch(root, null).watch,
      period: new Period(
        refreshTask,
        () => state.refresh.share(PASS, () => this.refreshPass(state)),
        this.clock,
      ),
      value: { reading: unread(), missed: false },
      pr,
      references: 0,
      asked: new Set(),
    };
    this.repos.set(root, state);
    return state;
  }

  // A repository rooted at home or the volume would route every other
  // checkout's activity through one stream.
  private watchesTree(root: string) {
    return (
      this.trees !== undefined &&
      root !== this.trees.home &&
      root !== path.parse(root).root
    );
  }

  // [LAW:one-source-of-truth] Rebind before each pass, even after a
  // checkout is removed and recreated at the same path.
  private followWatch(
    root: string,
    reference: WatchReference | null,
  ): { readonly watch: WatchReference; readonly move: WatchMove } {
    const gitDir = this.inner.resolveGitDir(root);
    const commonDir = this.inner.resolveCommonGitDir(gitDir);
    const tree = this.watchesTree(root);
    const spec = watchSpec(root, gitDir, commonDir, tree);
    // A pass between a worktree's removal and its re-add keeps the watch it
    // references (`follow`), and the period rebinds once the path names a
    // directory again. The build references nothing, and a slot the OS refused is
    // the registry's period to retry.
    const followed = this.watchers.follow(reference, spec, (event) => {
      const state = this.repos.get(root);
      if (!state) return;
      if (event.kind !== "changed") return this.changed(root);
      const refs = path.join(commonDir, "refs") + path.sep;
      let edited = false;
      for (const at of event.paths) {
        if (spec.targets.polled.includes(at)) return this.changed(root);
        if (at.startsWith(refs)) {
          const ref = at.slice(refs.length);
          if (state.refsDuringRead) state.refsDuringRead.add(ref);
          else if (affectsRef(ref, currentOf(state.value)))
            return this.changed(root);
        } else if (!at.startsWith(path.join(root, ".git") + path.sep)) {
          edited = true;
        }
      }
      if (edited) this.edited(state);
    });
    // [LAW:nothing-unseen] A rebind is the fact that the directories moved,
    // and which the repo hears now: a change that fires nothing is read
    // against this line, as the config cache's bind line.
    if (followed.move === "rebound") {
      this.logger(
        "info",
        `git watch bound root=${root} dirs=${spec.targets.dirs.map((d) => d.path).join(",")} polled=${spec.targets.polled.join(",")} deaf=${followed.watch.handle.deaf.length}`,
      );
    }
    return followed;
  }

  // File events include ignored build output. Coalesce the stream until
  // quiet, bounded by the former polling interval even for a nonstop build.
  // Ref and index changes bypass this wait.
  private edited(state: RepoState): void {
    if (state.references === 0) return this.changed(state.root);
    const since = state.edits?.since ?? this.clock.monotonic();
    state.edits?.cancel();
    const remaining = GIT_PERIOD_MS - elapsedMs(this.clock, since);
    if (remaining <= 0) return this.changed(state.root);
    const cancel = this.clock.after(
      state.period.task,
      Math.min(1500, remaining),
      () => {
        state.edits = undefined;
        this.changed(state.root);
      },
    );
    state.edits = { since, cancel };
  }

  private changedPass(state: RepoState, reason: PassReason): void {
    state.asked.add(reason);
    this.runPass(state);
  }

  // [LAW:no-silent-failure] A loop this starts is the clock's, which reports
  // what its passes threw; a trigger the running loop takes has nothing to
  // hand over.
  private runPass(state: RepoState): void {
    const trigger = state.refresh.run(PASS, () => this.refreshPass(state));
    if (trigger.kind === "started")
      this.clock.detach(state.period.task, () => trigger.done);
  }

  // The loop's work, whose throw reaches the clock that started it.
  // [LAW:no-ambient-temporal-coupling] The period lands when the pass ENDS,
  // however it ends, after its every await, so a tick that shares a running
  // pass is always followed by the landing that schedules the next one.
  private async refreshPass(state: RepoState): Promise<void> {
    try {
      await this.pass(state);
    } finally {
      const covered =
        this.watchesTree(state.root) &&
        this.trees?.events.delivery().kind === "delivering" &&
        !state.watch.handle.deaf.length &&
        currentOf(state.value).kind === "ok";
      state.period.landed(
        this.periodMs ?? (covered ? GIT_RECOVERY_MS : GIT_PERIOD_MS),
      );
    }
  }

  // One reference of a home: the repo, its value and its PR. A value or a PR key a
  // change went by is read by the pass `ask` queues, while this reader takes
  // what is stored. [LAW:one-source-of-truth] A PR read beside a value a
  // change went by would answer the branch the latest pass read, not the one
  // the repo is on now, so it is owed: the reader waits for the pass that
  // reads the value and keys the PR in one turn ([LAW:single-enforcer]
  // `movePr`).
  private reference(state: RepoState): Release {
    state.references++;
    if (state.value.missed) {
      state.pr.keyed = owedOf(state.pr.keyed);
      renew(state.pr);
      state.asked.add("resume");
    }
    // A key a pass left owed asks a pass of its own. An unkeyed PR has nothing
    // a reference could ask: the first pass, which the build asked for, is
    // still out, or it read no branch and the PR stands answered by it until a
    // pass reads one.
    if (state.pr.keyed.kind === "owed") state.asked.add("owed");
    this.updatePeriods(state);
    this.evict();
    return () => {
      state.references--;
      this.updatePeriods(state);
    };
  }

  // Whatever an ask added to `asked` is read by ONE pass, queued once it is all
  // in place. A new one must be read even if a pass is in flight that does not
  // include it, so it queues a pass rather than sharing one; a reason already
  // in `asked` means such a pass is queued, and it will see this one too.
  private queue(state: RepoState, before: number): void {
    if (state.asked.size > before) this.runPass(state);
  }

  private updatePeriods(state: RepoState): void {
    state.period.setReferenced(state.references > 0);
    state.pr.period.setReferenced(
      state.references > 0 && currentKey(state.pr.keyed) !== undefined,
    );
  }

  // What one read asks of its repo: the repo's state, built pending on its
  // first ask, referenced by `references` before any pass is queued, so the pass sees its
  // reader, and a first value and the PR's first key ride one pass (which reads
  // the remote beside the value).
  private ask(root: string, references: References): RepoState {
    const known = this.repos.get(root);
    if (known !== undefined) this.touch(known);
    const state = known ?? this.built(root);
    // A new repo's first pass is asked for here, so `queue` sees it.
    const before = state.asked.size;
    if (known === undefined) state.asked.add("first");
    references.take(referenceKey(root), () => this.reference(state));
    this.queue(state, before);
    return state;
  }

  // One pass: read the repo and the remote beside the branch it read; store
  // the outcome, log each failure once, and move the PR's key — all in one
  // turn once the reads land, so no read sees a branch's value beside another
  // branch's PR. Each pass that lands writes one refresh event.
  private async pass(state: RepoState): Promise<void> {
    if (this.repos.get(state.root) !== state) return;
    const startedAt = this.clock.monotonic();
    const asked = [...state.asked];
    state.asked.clear();
    state.edits?.cancel();
    state.edits = undefined;
    const followed = this.followWatch(state.root, state.watch);
    state.watch = followed.watch;
    const refs = (state.refsDuringRead = new Set<string>());
    const { outcome, remote, prNumber } = await this.inner
      .readCheckout(state.root)
      .catch((error) => ({
        outcome: threw("git fetch")(error),
        prNumber: undefined,
        remote: ABSENT,
      }));
    state.refsDuringRead = undefined;
    // Dropped or closed while the read was out: nothing of it is stored, and
    // [LAW:nothing-unseen] the read is its own abandoned event.
    if (this.repos.get(state.root) !== state)
      return this.gitRefreshes.abandoned(
        state.root,
        triggerOf(asked),
        elapsedMs(this.clock, startedAt),
      );
    const failures = new Set(failuresOf(outcome));
    state.value.missed = false;
    settle(state.value, outcome);
    if ([...refs].some((ref) => affectsRef(ref, outcome)))
      this.changed(state.root);
    // An `absent` repo — a removed worktree, a deleted `.git` — is stored as
    // absent like any outcome. A state has one lifetime rule: kept while in
    // use, and bounded by the LRU once nothing uses it.
    const branch = branchOf(outcome);
    const prMove: PrMove =
      branch === undefined
        ? unkeyedPr(state.pr, failures)
        : this.movePr(state, prNumber ?? branch, remote);
    this.updatePeriods(state);
    // [LAW:no-silent-failure] Logged once, by the refresh that failed, every
    // reason it met on the one event; a read of the stored value never logs
    // it again.
    this.gitRefreshes.recorded(
      `${state.root} asked=${asked.join(",") || "-"} pr=${prMove} watch=${followed.move}`,
      triggerOf(asked),
      failures.size === 0 ? ok(null) : failed([...failures].join("; "), "read"),
      elapsedMs(this.clock, startedAt),
    );
  }

  // [LAW:one-source-of-truth] The PR's key is every input its value depends on
  // — the branch and the remote — so a branch switch or a re-pointed origin is
  // a new key: its reading is pending until the new lookup lands, and an old
  // key's answer is never stored for a new one. The same key is left to its
  // own period. [LAW:decomposition] The lookup is the PR source's own work,
  // started here and never awaited by a git pass, so a slow forge never holds
  // back the next local refresh.
  private movePr(
    state: RepoState,
    branch: string | number,
    remote: Outcome<string>,
  ): PrMove {
    const { pr } = state;
    // Structural, so no branch or remote spelling can read as another's.
    const key = JSON.stringify([
      branch,
      remote.kind,
      remote.kind === "ok" ? remote.value : null,
    ]);
    if (currentKey(pr.keyed) === key) return "kept";
    pr.target = { branch, remote };
    const known = pr.seen.get(key);
    if (known !== undefined) {
      pr.seen.delete(key);
      pr.seen.set(key, known);
      pr.keyed = { kind: "current", key };
      settle(pr, known.outcome);
      pr.period.landed(prPeriodOf(known), known.at);
      return "recalled";
    }
    if (state.references === 0) {
      pr.keyed = { kind: "owed", key };
      renew(pr);
      return "owed";
    }
    renew(pr);
    pr.keyed = { kind: "current", key };
    this.clock.detach(pr.period.task, () =>
      this.readPr(state, pr, key, "first"),
    );
    return "looked-up";
  }

  // One lookup for the PR's current key; an ask for a key already being looked
  // up shares that lookup. The forge dispatch delegates to
  // inner.resolvePullRequest — this layer is the source's lifecycle only.
  private readPr(
    state: RepoState,
    pr: PrSource,
    key: string,
    by: "first" | "period",
  ): Promise<void> | undefined {
    // [LAW:one-source-of-truth] A lookup in flight is its starter's to
    // report: one that shares it hands back nothing to report twice.
    if (pr.inFlight.has(key)) return undefined;
    // A queued lookup must keep the key's branch even if the user checks
    // out another one before it obtains a network slot.
    const { branch, remote } = pr.target;
    // The lookup's own time: taken when it gets its slot, since the logged
    // duration is the forge's, not the wait behind other repos' lookups.
    let startedAt = this.clock.monotonic();
    const lookup: Promise<Outcome<PullRequest>> =
      remote.kind === "ok"
        ? this.forgeLookups
            .run(() => {
              startedAt = this.clock.monotonic();
              return this.inner.resolvePullRequest(
                state.root,
                remote.value,
                branch,
              );
            })
            .catch(threw("PR lookup"))
        : Promise.resolve(remote);
    const done = lookup.then((outcome) => {
      pr.inFlight.delete(key);
      const took = elapsedMs(this.clock, startedAt);
      if (this.repos.get(state.root) !== state)
        return this.prRefreshes.abandoned(
          `${state.root} branch=${logfmtValue(String(branch))}`,
          by,
          took,
        );
      // Kept under its own key whether or not the PR has moved on since.
      const at = this.clock.monotonic();
      const answer: PrAnswer = {
        outcome,
        at,
        failures:
          outcome.kind === "failed" ? (pr.seen.get(key)?.failures ?? 0) + 1 : 0,
      };
      pr.seen.delete(key);
      pr.seen.set(key, answer);
      for (const oldest of pr.seen.keys()) {
        if (pr.seen.size <= PR_KEYS_KEPT) break;
        pr.seen.delete(oldest);
      }
      if (currentKey(pr.keyed) === key) {
        settle(pr, outcome);
        pr.period.landed(prPeriodOf(answer), at);
      }
      // [LAW:no-ambient-temporal-coupling] Recorded after the answer is kept
      // and the period lands, so a throw in the record costs neither.
      this.prRefreshes.recorded(
        `${state.root} branch=${logfmtValue(String(branch))}`,
        by,
        outcome,
        took,
      );
    });
    pr.inFlight.add(key);
    return done;
  }

  private drop(state: RepoState): void {
    // [LAW:no-silent-failure] A reader waiting on a first value of a dropped
    // state is answered, never left waiting on a pass that will store nothing.
    const gone = failed(`git state dropped: ${state.root}`, "read");
    answerPending(state.value, gone);
    answerPending(state.pr, gone);
    this.repos.delete(state.root);
    state.edits?.cancel();
    state.refresh.clear();
    state.watch.handle.release();
    state.period.dispose();
    state.pr.period.dispose();
  }

  // The LRU bounds the repos nothing references; a referenced repo is never evicted, so
  // those are bounded by their readers (the render cache's budget).
  private evict(): void {
    for (const state of this.repos.values()) {
      if (this.repos.size <= this.maxRepos) return;
      if (state.references > 0) continue;
      this.drop(state);
      this.logger("info", `gitCache evict ${state.root}`);
    }
  }

  close(): void {
    // In-flight passes still resolve (an await on inner.getGitInfo cannot be
    // cancelled) but find their state gone and store nothing; no queued pass is
    // honoured after this (drop clears each loop).
    this.closed = true;
    this.unsubscribe?.();
    for (const state of this.repos.values()) this.drop(state);
    this.repos.clear();
    this.resolutions.clear();
  }
}
