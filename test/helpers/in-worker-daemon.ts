import { noTmuxReads } from "../helpers/tmux-reads";
import { WatcherRegistry, type WatchDirectory } from "../../src/daemon/cache/watchers";
import { type Timekeeper, timeoutSignal } from "../../src/time";
import type { HeldClock } from "./held-clock";
import { manualDirectoryWatches } from "../../scripts/lib/draw-fixtures/directory-watches";
import type { ScriptedPrograms } from "../../scripts/lib/draw-fixtures/fake-launcher";
// [LAW:one-source-of-truth] The tests' one composition root for a daemon in a
// jest worker. It is the shell a process puts over the daemon, and no more: the
// request handling is the daemon's and a connection is `handleConnection`, so
// the render a test reads is the one a client reads. What a test talks to it
// through is daemon-e2e's helpers, which take this in place of a socket path.

import { systemRegion } from "../../src/utils/region";
import { inProcessParser } from "../../src/utils/transcript-parser";
import { inProcessRenderer } from "../../src/in-process-renderer";
import { HOST } from "../../scripts/lib/host";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { addAbortSignal, type Duplex } from "node:stream";

import { handleConnection } from "../../src/daemon/connection";
import {
  createDaemon,
  type ServedDaemon,
  type DaemonInputs,
  type PreparedDaemon,
  type RunningBundle,
} from "../../src/daemon/daemon";
import type { SessionStorage } from "../../src/daemon/session-stores";
import { DEFAULT_RENDERER_NAME } from "../../src/daemon/foundations/renderer-name";
import { memoryLimitBytes } from "../../src/daemon/limits";
import { DaemonLog, logLines } from "../../src/daemon/log";
import { loggedAtOrAbove } from "../../scripts/lib/daemon/log";
import {
  daemonPaths,
  type DaemonPaths,
} from "../../src/daemon/paths";
import { productionAdapters } from "../../src/daemon/production-adapters";
import {
  classifyInbound,
  PROTOCOL_VERSION,
  type ReaderRenderRequest,
  type Response,
} from "../../src/daemon/foundations/protocol";
import { parseFrame, type Frame } from "../../src/render/frame";
import { daemonClock } from "../../src/host";
import type { StatsSnapshot } from "../../src/daemon/foundations/stats-snapshot";
import type { DaemonLogger } from "../../src/utils/logger";
import { duringRequest, requestOn, type DaemonEndpoint } from "../../scripts/lib/daemon/wire";
import type { StartBarDaemon } from "../../scripts/lib/drive-bar";
import { memoryConnection } from "./memory-connection";
import { atTestEnd, quotedInFailure, untilTestEnds } from "./test-end";
import type { FetchPricing } from "../../src/daemon/cache/pricing";
import { ok } from "../../src/utils/outcome";
import { TAKEN } from "../../src/daemon/foundations/delivery";
import { fakeProbe } from "../../src/proc/process-probe-fake";

// [LAW:effects-at-boundaries] No daemon a case builds reaches the network: its
// price fetch answers the repository's pricing.json, the file the remote one
// is published from. A case about the fetch passes its own.
const REPO_PRICES = fs.readFileSync(
  path.join(__dirname, "..", "..", "pricing.json"),
  "utf8",
);
const repoPricing: FetchPricing = () => Promise.resolve(ok(REPO_PRICES));

// [LAW:one-source-of-truth] A case hands a daemon no log of its own: the
// harness builds the one log, at the path it reads back for a failing case,
// so what the daemon writes and what a failure quotes cannot be two files.
export type DaemonOverrides = Partial<
  Omit<DaemonInputs, "sessionStorage" | "paths" | "watchers" | "daemonLog">
> & {
  readonly watchDirectory?: WatchDirectory;
  readonly watchClock?: Timekeeper;
  readonly paths?: DaemonPaths;
  readonly sessionStorage?: (log: DaemonLogger) => Partial<SessionStorage>;
};

// A bundle at `checkout`, which need not exist: nothing runs it unless a case
// lays one down there.
export function bundleAt(
  checkout: string,
  digest: string | null = null,
): RunningBundle {
  const file = path.join(checkout, "dist", "index.mjs");
  return {
    digest,
    path: file,
    node: [process.execPath],
    entry: file,
    targets: [file],
  };
}

// A daemon with the log it writes to, which the case that built it ends.
interface DaemonHarness<Core> {
  readonly daemon: Core;
  readonly daemonLog: DaemonLog;
  // Where the daemon was aimed, which the env no longer says once a case passes
  // its own.
  readonly paths: DaemonPaths;
}

// A daemon built as a process builds one, serving, unarmed unless its case arms it: the
// memory backstop and the bundle watch would end it on the worker's own memory
// and a bundle that isn't running. Arming also starts file-event delivery, whose
// period drives the watcher's judge and the catch-up reload, so a daemon here
// hears a watch only by a delivered event, which is what a watcher case proves.
// Delivery unstarted is `unmeasured` with nothing missed, and adds no warning
// (src/daemon/cache/file-events.ts).
export function buildDaemon(
  overrides: DaemonOverrides = {},
): DaemonHarness<ServedDaemon> {
  const built = prepareDaemon(overrides);
  try {
    return { ...built, daemon: built.daemon.serve() };
  } catch (error) {
    built.daemonLog.dispose();
    throw error;
  }
}

type DaemonLauncher = ReturnType<DaemonInputs["launcher"]>;

// [LAW:one-source-of-truth] The harness's answer for tmux: no server. A
// reported pane can trigger session-name and migration reads even with a fake
// observer, so a call addressed to a socket is answered as tmux answers one
// nobody listens on, an unaddressed call is loud, and every other program is
// the wrapped launcher's. It stands over the harness's default launcher and
// over a bar's scripted programs. A launcher a case passes a daemon itself
// gets none of it: that case owns every program on its launcher, tmux's
// replies among them.
const withNoTmuxServer = (launcher: DaemonLauncher): DaemonLauncher => ({
  ...launcher,
  async launch(request) {
    if (request.bin !== "tmux") return launcher.launch(request);
    const [flag, socket] = request.args;
    if (flag !== "-S" || !socket)
      throw Error("unexpected unaddressed tmux call in daemon fixture");
    return {
      ok: false,
      reason: "non-zero",
      exitCode: 1,
      signal: null,
      stdout: "",
      stderr: "no server running on " + socket,
    };
  },
});

export function prepareDaemon(
  { watchDirectory, watchClock, ...overrides }: DaemonOverrides = {},
): DaemonHarness<PreparedDaemon> {
  // The env a case placed names where the daemon lives, read once here.
  const paths = overrides.paths ?? daemonPaths(HOST);
  fs.mkdirSync(paths.state, { recursive: true });
  // [LAW:single-enforcer] Every daemon here has a home of its own, empty, so
  // nothing a case sends can have it read the account's: a request naming no
  // Claude config dir scans the home's, which here holds nothing.
  const home = path.join(paths.state, "home");
  fs.mkdirSync(home, { recursive: true });
  // [LAW:single-enforcer] The daemon's clock from the process's builder: what
  // its tasks throw goes to its inbox, so a case sees a throw where a user
  // does, on the bar.
  const clock = overrides.clock ?? daemonClock();
  const daemonLog = new DaemonLog(paths.log, clock);
  // [LAW:nothing-unseen] A test that fails with this daemon up says what the
  // daemon logged at warn or above while it ran, so a failed run names what
  // the daemon knew and no test reads the log to report it. The log is
  // registered before the daemon is built: the mark taken here is read before
  // any line of the daemon's start can reach the file, so a test that builds
  // its daemon quotes that start too.
  // [LAW:one-source-of-truth] Read through the log's one reader, once every
  // line this daemon logged so far is in the file.
  const landed = async (): Promise<string[]> => {
    await daemonLog.drained();
    return logLines(paths.log);
  };
  quotedInFailure(`what the daemon logged at warn or above to ${paths.log}`, {
    mark: async () => (await landed()).length,
    since: async (mark: number) => {
      const lines = await landed();
      // [LAW:no-silent-failure] The reader answers no lines for a log that is
      // not there, which would read as a daemon that logged nothing. With the
      // directory made above gone, what the daemon logged is not known, so
      // the read fails and says that. A directory that is there with no log
      // in it stays silent: that daemon logged nothing.
      if (!fs.existsSync(paths.state))
        throw new Error(
          `${paths.state} no longer exists, so what the daemon logged is not known`,
        );
      return loggedAtOrAbove("warn", lines.slice(mark));
    },
  });
  try {
    const adapters = productionAdapters(paths, daemonLog, clock);
    const daemon = createDaemon({
      region: systemRegion(),
      ...adapters,
      // The default fixture has no tmux server. Cases with a server supply
      // their command replies, through a launcher of their own.
      launcher: (owner) => withNoTmuxServer(adapters.launcher(owner)),
      watchers: (owner) => new WatcherRegistry({
        ...owner,
        clock: watchClock ?? owner.clock,
        watchDirectory: watchDirectory ?? manualDirectoryWatches().open,
      }),
      tmuxObserver: () => ({
      ...noTmuxReads,
        observe(_socket, _format, events) {
          events.lost({ kind: "gone", reason: "no tmux server in this fixture" });
          return { readEarly: () => 1, close() {} };
        },
      }),
      fetchPricing: repoPricing,
      renderer: inProcessRenderer(),
      transcriptParser: () => inProcessParser(),
      bundle: bundleAt(path.join(paths.state, "checkout")),
      host: { ...HOST, home },
      memoryLimitBytes: memoryLimitBytes(process.env),
      clock,
      // [LAW:no-silent-failure] Nothing here should end a worker, so a reply that
      // carries an exit is loud. A case about the exit passes its own.
      exit: (code) => {
        throw new Error(`a daemon under test asked to exit ${code}`);
      },
      rendererName: DEFAULT_RENDERER_NAME,
      // No process runs until a case starts one.
      probe: fakeProbe(),
      ...overrides,
      paths,
      daemonLog,
      sessionStorage: (log) => ({
        ...adapters.sessionStorage(log),
        ...overrides.sessionStorage?.(log),
      }),
    });
    return { daemon, daemonLog, paths };
  } catch (e) {
    // The log this call opened is the call's to end when no daemon takes it up.
    daemonLog.dispose();
    throw e;
  }
}

// A request handled as the connection hands it on, its reply settled as
// delivered: what a client of this daemon reads.
export async function replyOf(
  daemon: ServedDaemon,
  req: Parameters<ServedDaemon["reply"]>[0],
): Promise<Response> {
  const handled = await daemon.handle(
    classifyInbound(req),
    () => false,
    daemon.stats.accept(),
    () => false,
  );
  if (handled.kind !== "reply") throw new Error("expected a reply");
  handled.settled(TAKEN);
  if (!handled.resp.ok) throw new Error(handled.resp.error);
  return handled.resp;
}

// A render's frame.
export async function frameOf(
  daemon: ServedDaemon,
  req: ReaderRenderRequest,
): Promise<Frame> {
  const resp = await replyOf(daemon, req);
  if (!("frame" in resp))
    throw new Error(`a render answered no frame: ${JSON.stringify(resp)}`);
  return parseFrame(resp.frame);
}

// The daemon's counts from its request handling, past the connection: the 200 ms
// guard is the connection's, and a busy machine is no fact about them.
export async function statsOf(daemon: ServedDaemon): Promise<StatsSnapshot> {
  const { resp } = await daemon.reply(
    { v: PROTOCOL_VERSION, kind: "stats" },
    () => false,
    daemon.stats.accept(),
    () => false,
  );
  if (!resp.ok || !("stats" in resp))
    throw new Error(`stats failed: ${JSON.stringify(resp)}`);
  return resp.stats;
}

export interface InWorkerDaemon extends DaemonEndpoint {
  readonly daemon: ServedDaemon;
  // A client's end of a new connection.
  connect(): Duplex;
  // Exposes the same daemon on a real socket for clients that open their
  // own connection, including the frame stream.
  listen(sockPath: string): Promise<void>;
  stop(): Promise<void>;
}

// What a spawned daemon is given is its whole environment, so a key `env` leaves
// out is unset here too.
function placeEnv(env: NodeJS.ProcessEnv): void {
  const placed = { ...env };
  for (const key of Object.keys(process.env)) delete process.env[key];
  Object.assign(process.env, placed);
}

// [LAW:single-enforcer] What a bar is given of a daemon in this worker, on
// the machine's clock or a held one, by the starters below and by a starter a
// case writes around a `startDaemon` of its own. Its directories go as every
// other daemon directory in the suite goes: at the end of the test or file
// whose code stopped the bar, never in the stop. The daemon's log is in them,
// and most cases stop their bar themselves, so directories that went with the
// stop would leave a failing case's end no log to quote.
export const inWorkerBarDaemon = (daemon: InWorkerDaemon) => ({
  target: daemon,
  stop: daemon.stop,
  removeDirectories: atTestEnd,
});

// A bar on a daemon in this worker (scripts/lib/drive-bar.ts).
// The daemon runs in this worker, whose environment it swaps to the one it
// is given, so the bar's isolated env lands over the worker's own, which
// test/setup.ts already isolated from the developer's.
export const startBarDaemon: StartBarDaemon = async ({ env }) =>
  inWorkerBarDaemon(startDaemon({ ...process.env, ...env }));

type HeldDaemonClock = HeldClock & DaemonInputs["clock"];

// [LAW:one-source-of-truth] The one body of a held bar's start: a scripted
// render, its signed click, and the daemon all read the clock the case
// advances. Log I/O settles without spending animation time.
function heldBarDaemon(
  env: NodeJS.ProcessEnv,
  clock: HeldDaemonClock,
  overrides: Pick<DaemonOverrides, "launcher">,
): Awaited<ReturnType<StartBarDaemon>> {
  const daemon = startDaemon(
    { ...process.env, ...env },
    { ...overrides, clock },
  );
  return {
    ...inWorkerBarDaemon(daemon),
    waits: {
      // [LAW:no-ambient-temporal-coupling] A request ends at the held clock's
      // timeout or at its test's end, whichever is first. The timeout passes
      // only if the case advances the clock that far, and a case inside its
      // render advances nothing, so a render that never settles is stopped by
      // its test's end: the render helper then says what the daemon logged
      // across its asks, and the end names the request as any wait it stopped.
      request: (what, ms, run) =>
        untilTestEnds(
          (ended) =>
            run(
              AbortSignal.any([
                ended,
                timeoutSignal(clock, "scripted bar request", ms),
              ]),
            ),
          what,
        ),
      log: (reached, what) =>
        untilTestEnds(async (end) => {
          while (!(await reached())) {
            end.throwIfAborted();
            await clock.settle(0);
          }
        }, what),
    },
  };
}

// A held bar whose programs are the harness's default: the machine's, with
// tmux answered as no server.
export const startHeldBarDaemon =
  (makeClock: () => HeldDaemonClock): StartBarDaemon =>
  // A restarted daemon needs its own task-throw inbox.
  async ({ env }) => heldBarDaemon(env, makeClock(), {});

// [LAW:no-ambient-temporal-coupling] A held bar over the programs its case
// scripted. The daemon's clock is the programs' own, so an advance that lets a
// program answer is one the daemon's waits make. A bar's session reports a
// pane, and tmux is answered above the programs as the default launcher
// answers it, so it is not one of the programs the case scripts. The programs
// have the one clock, whose throw inbox a daemon takes for good: a bar started
// here is not restarted.
export const startScriptedBarDaemon =
  (programs: ScriptedPrograms<HeldDaemonClock>): StartBarDaemon =>
  async ({ env }) =>
    heldBarDaemon(env, programs.clock, {
      launcher: (owner) => withNoTmuxServer(programs.launcher(owner)),
    });

// [LAW:no-shared-mutable-globals] The env that daemons started here hold, and
// how many, with the env the first of them found, which the last to stop puts
// back. `process.env` is the worker's one ambient value, so the harness is its
// single owner: a start that asks for another env than a daemon not yet stopped
// holds would swap it under that daemon, and a stop that put back what its own
// start found would leave an earlier start's env behind.
let held: {
  readonly env: NodeJS.ProcessEnv;
  readonly before: NodeJS.ProcessEnv;
  starts: number;
} | null = null;

const sameEnv = (a: NodeJS.ProcessEnv, b: NodeJS.ProcessEnv): boolean =>
  JSON.stringify(Object.entries(a).sort()) ===
  JSON.stringify(Object.entries(b).sort());

// A daemon serving this worker, placed by `env`: the env a spawned daemon would
// be given is this file's own until `stop`, and the daemon's paths are read from
// it once, at the build. One test file's `process.env` is its own, so a start
// asking for another env than a daemon not yet stopped holds is refused; a case
// that wants two daemons over different places builds them with `buildDaemon`
// and paths of their own.
export function startDaemon(
  env: NodeJS.ProcessEnv,
  overrides: DaemonOverrides = {},
): InWorkerDaemon {
  if (held !== null && !sameEnv(held.env, env)) {
    throw new Error(
      "startDaemon: this worker's env is held by a daemon that has not stopped, and this start asks for another",
    );
  }
  const before = held?.before ?? { ...process.env };
  placeEnv(env);
  let daemon: ServedDaemon;
  let daemonLog: DaemonLog;
  let paths: DaemonPaths;
  try {
    ({ daemon, daemonLog, paths } = buildDaemon(overrides));
  } catch (e) {
    if (held === null) placeEnv(before);
    throw e;
  }
  held = held ?? { env: { ...env }, before, starts: 0 };
  let stopping: Promise<void> | undefined;
  held.starts++;
  const open = new Set<Duplex>();
  const servers: net.Server[] = [];

  const serve = (end: Duplex): void => {
    open.add(end);
    end.once("close", () => open.delete(end));
    handleConnection(daemon, end);
  };

  const connect = (): Duplex => {
    const { daemonEnd, client } = memoryConnection();
    serve(daemonEnd);
    return client;
  };

  // [LAW:single-enforcer] A close leaves a connection open because a process's
  // exit ends it, so here the shell's end does: a subscriber hears the daemon
  // go, and a request's backstop goes with its stream. What is logged by now
  // is awaited and the log ended before the case's next daemon opens the same
  // file. The teardown is awaited, so its session state is on disk before the
  // next daemon reads it; a closed daemon's work needs no wait here, so what
  // close settles goes unread: its launches are refused, by its own launcher,
  // and a line of its says it came after the close.
  const teardown = async (): Promise<void> => {
    try {
      await daemon.close();
    } finally {
      // All of it even when the close throws: otherwise the next start in
      // this worker inherits the env, and the end removes the directories
      // under lines still on their way to the log, which makes them again.
      for (const end of open) end.destroy();
      await Promise.all(
        servers.map((server) => new Promise((closed) => server.close(closed))),
      );
      await daemonLog.drained();
      daemonLog.dispose();
      if (held !== null && --held.starts === 0) {
        placeEnv(held.before);
        held = null;
      }
    }
  };
  // One stop of one daemon, whoever asks (the case's own, then its end's):
  // only it counts down what is held, and every asker waits for it to finish.
  // [LAW:no-silent-failure] Its failure is the first asker's to report, the
  // case or its end, so a later asker hears no second copy of it.
  const stop = (): Promise<void> => {
    if (stopping !== undefined) return stopping.catch(() => {});
    stopping = teardown();
    return stopping;
  };

  // [LAW:single-enforcer] Stopped at the end of whatever started it, its test
  // or its file, so a start that a timed-out body made after its hook's own
  // cleanup still puts the worker's env back before the next file needs it.
  atTestEnd("the daemon in this worker", stop);
  return {
    daemon,
    log: paths.log,
    now: () => daemon.clock.now(),
    connect,
    listen: (sockPath) =>
      new Promise((resolve, reject) => {
        const server = net.createServer(serve);
        servers.push(server);
        server.once("error", reject);
        server.listen(sockPath, () => {
          // A server's later error is nobody's rejection: left unheard, it's loud.
          server.off("error", reject);
          resolve();
        });
      }),
    send: (req, budgetMs, end) =>
      duringRequest(end, (pending) => {
        const client = connect();
        return requestOn(
          pending ? addAbortSignal(pending, client) : client,
          req,
          budgetMs,
        );
      }),
    stop,
  };
}
