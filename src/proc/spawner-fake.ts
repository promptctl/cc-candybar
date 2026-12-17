// [LAW:effects-at-boundaries] An in-memory `Spawner`: the children a test
// scripts, on the clock it hands in. Launch decisions (timeout, abort, output
// bound, rate limit, scope refusal) live in launch.ts and run unchanged over it,
// so a test of one holds a clock and advances it instead of waiting for a
// process. Only the fake assembly and tests import this; the contract in
// test/contract/spawner.contract.ts is what lets a test trust it.
//
// A program is registered by what it does, as data (`Behaviour`), not by how a
// shell would do it. A program nobody registered does not exist: the spawn fails
// as a missing binary does, so a test cannot launch something it did not script.

import { EventEmitter } from "node:events";
import { PassThrough, Writable, type Readable } from "node:stream";
import type { Timekeeper } from "../time";
import type { SpawnedChild, Spawner } from "./spawner";

// Read off the port, so this file names nothing of the OS's module.
type SpawnOptions = Parameters<Spawner["spawn"]>[2];

// What a program does once started.
export interface Behaviour {
  readonly stdout?: string;
  readonly stderr?: string;
  // Writes this many bytes of stdout, past any bound a launch keeps.
  readonly floods?: number;
  // Runs this long, then exits with `exitCode`. Infinity never exits on its own.
  readonly runsFor: number;
  readonly exitCode: number;
  // Signals that do not end it: the program ignores them.
  readonly ignores?: readonly NodeJS.Signals[];
  // What reading its stdin does: `echo` writes it to stdout and exits 0 when it
  // ends; `until-end` exits 0 when it ends, writing nothing. Absent, stdin is
  // never read.
  readonly stdin?: "echo" | "until-end";
  // The OS refuses to start it, with this errno: a program found that cannot
  // run (EACCES). It starts no process, as a missing program does.
  readonly refuses?: string;
}

export const exits = (exitCode = 0, stdout = "", stderr = ""): Behaviour => ({
  stdout,
  stderr,
  runsFor: 0,
  exitCode,
});
export const runsFor = (ms: number, behaviour: Behaviour): Behaviour => ({
  ...behaviour,
  runsFor: ms,
});
export const hangs = (): Behaviour => ({
  runsFor: Infinity,
  exitCode: 0,
});
export const cannotRun = (errnoCode = "EACCES"): Behaviour => ({
  runsFor: 0,
  exitCode: 0,
  refuses: errnoCode,
});
export const floods = (bytes: number): Behaviour => ({
  ...hangs(),
  floods: bytes,
});
export const ignoring = (
  signals: readonly NodeJS.Signals[],
  behaviour: Behaviour,
): Behaviour => ({ ...behaviour, ignores: signals });
export const readsStdin = (
  mode: NonNullable<Behaviour["stdin"]>,
): Behaviour => ({ ...hangs(), stdin: mode });

// [LAW:types-are-the-program] What a registration is asked of a start: its
// program, its arguments, and the options it is started with. A program that
// is told where to act by its working directory (a status read, a forge
// lookup) names no directory in its arguments, so a registration for one
// directory reads the options.
export type Match = (
  bin: string,
  args: readonly string[],
  options: SpawnOptions,
) => boolean;
// A match on the command alone holds wherever the program is started, so it is
// asked without the options.
type CommandMatch = (bin: string, args: readonly string[]) => boolean;
// Any invocation of this program.
export const program =
  (name: string): CommandMatch =>
  (bin) =>
    bin === name;
// `/bin/sh -c <command>`: the form every shell source launches.
export const shell =
  (command: string): CommandMatch =>
  (bin, args) =>
    bin === "/bin/sh" && args[0] === "-c" && args[1] === command;
// A match narrowed to the starts in one directory.
export const startedIn =
  (cwd: string, match: Match): Match =>
  (bin, args, options) =>
    options.cwd === cwd && match(bin, args, options);

// One start, as the test can inspect it.
export interface Spawn {
  readonly bin: string;
  readonly args: readonly string[];
  readonly options: SpawnOptions;
  // Undefined for a program that could not start, as for a real one.
  readonly pid: number | undefined;
  // Everything written to its stdin.
  stdin: string;
  readonly signals: NodeJS.Signals[];
  // How it ended; null while it runs.
  ended: {
    readonly code: number | null;
    readonly signal: NodeJS.Signals | null;
  } | null;
}

export interface FakeSpawner extends Spawner {
  // The most recent registration that matches a start serves it.
  program(match: Match, behaviour: Behaviour): void;
  readonly spawned: readonly Spawn[];
  // A group no spawned child leads: a pid the test names, as a recycled or
  // foreign one. `refuses` is a group whose members changed their uid, which
  // answers EPERM to every signal.
  seedGroup(pid: number, options?: { refuses?: boolean }): { end(): void };
}

interface Group {
  readonly refuses: boolean;
  ended(): boolean;
  deliver(sig: NodeJS.Signals): void;
}

const errno = (code: string, syscall: string, bin: string): Error =>
  Object.assign(new Error(`${syscall} ${bin} ${code}`), {
    code,
    syscall: `${syscall} ${bin}`,
  });

// Sockets have these; a launch calls them on the pipes it leaves open.
const pipe = (): PassThrough =>
  Object.assign(new PassThrough(), { ref() {}, unref() {} });

const whenClosed = (stream: Readable | Writable, then: () => void): void =>
  stream.closed ? then() : void stream.once("close", then);

const CHUNK = 64 * 1024;

export function fakeSpawner(clock: Timekeeper): FakeSpawner {
  const registered: Array<{ match: Match; behaviour: Behaviour }> = [];
  const spawned: Spawn[] = [];
  // Every running child by its pid; a group only for a child that leads one
  // (started detached), as the OS keeps them.
  const processes = new Map<number, Group>();
  const groups = new Map<number, Group>();
  let nextPid = 40_000;

  const behaviourOf = (
    bin: string,
    args: readonly string[],
    options: SpawnOptions,
  ) =>
    [...registered].reverse().find((r) => r.match(bin, args, options))
      ?.behaviour;

  const stdioPiped = (options: SpawnOptions, index: number): boolean => {
    const { stdio } = options;
    const entry = Array.isArray(stdio) ? stdio[index] : stdio;
    return entry === undefined || entry === "pipe";
  };

  function start(
    bin: string,
    args: readonly string[],
    options: SpawnOptions,
  ): SpawnedChild {
    const behaviour = behaviourOf(bin, args, options);
    const events = new EventEmitter();
    // A program writes to its streams whether or not they were piped: only a
    // piped one reaches the child, and the rest are dropped as written.
    const output = (index: number) => {
      const stream = pipe();
      if (stdioPiped(options, index)) return { stream, child: stream };
      stream.resume();
      return { stream, child: null };
    };
    const stdout = output(1);
    const stderr = output(2);
    const out = stdout.stream;
    const err = stderr.stream;
    const outputs = [stdout.child, stderr.child].filter((s) => s !== null);
    const stdinText: Buffer[] = [];
    const inn = Object.assign(
      new Writable({
        write(chunk: Buffer, _enc, done) {
          stdinText.push(chunk);
          if (behaviour?.stdin === "echo")
            timers.push(
              clock.after(`fake echo ${bin}`, 0, () => out.write(chunk)),
            );
          // Decoded whole, so a character split across chunks is not.
          record.stdin = Buffer.concat(stdinText).toString();
          done();
        },
      }),
      // As the pipes' sockets have them.
      { ref() {}, unref() {} },
    );
    const child = Object.assign(events, {
      pid: undefined as number | undefined,
      stdin: stdioPiped(options, 0) ? inn : null,
      stdout: stdout.child,
      stderr: stderr.child,
      exitCode: null as number | null,
      signalCode: null as NodeJS.Signals | null,
      ref: () => child,
      unref: () => child,
    });
    const record: Spawn = {
      bin,
      args,
      options,
      pid: undefined,
      stdin: "",
      signals: [],
      ended: null,
    };

    if (behaviour === undefined || behaviour.refuses !== undefined) {
      // [LAW:no-silent-failure] Nothing registered it: it fails as a missing
      // binary does, never as a program that quietly succeeded. One the OS
      // refuses fails the same way, with its own errno.
      spawned.push(record);
      clock.after(`fake spawn refusal ${bin}`, 0, () => {
        inn.destroy();
        events.emit(
          "error",
          errno(behaviour?.refuses ?? "ENOENT", "spawn", bin),
        );
        for (const s of outputs) s.end().resume();
        record.ended = { code: -2, signal: null };
        events.emit("close", -2, null);
      });
      return child as unknown as SpawnedChild;
    }

    const pid = nextPid++;
    child.pid = pid;
    (record as { pid: number }).pid = pid;
    spawned.push(record);
    const timers: Array<() => void> = [];
    let done = false;

    const finish = (code: number | null, signal: NodeJS.Signals | null) => {
      if (done) return;
      done = true;
      // [LAW:effects-at-boundaries] These scripted programs have no other
      // stdin reader. Retire the pipe before reporting their exit, so a late
      // write gets Node's stream error without reaching the echo program.
      inn.destroy();
      timers.forEach((clear) => clear());
      child.exitCode = code;
      child.signalCode = signal;
      record.ended = { code, signal };
      for (const s of outputs) {
        if (s.listenerCount("data") === 0) s.resume();
        s.end();
      }
      events.emit("exit", code, signal);
      // [LAW:no-ambient-temporal-coupling] `close` follows the streams', as a
      // process's does, so a reader has seen every byte by then.
      let open = outputs.length;
      const closed = () => {
        if (--open <= 0) events.emit("close", code, signal);
      };
      if (open === 0) closed();
      else for (const s of outputs) whenClosed(s, closed);
    };
    const ending = (code: number) =>
      clock.after(`fake exit ${bin}`, 0, () => finish(code, null));

    const itself: Group = {
      refuses: false,
      ended: () => done,
      deliver: (sig) => {
        record.signals.push(sig);
        if (done || behaviour.ignores?.includes(sig)) return;
        clock.after(`fake signal ${bin}`, 0, () => finish(null, sig));
      },
    };
    processes.set(pid, itself);
    if (options.detached === true) groups.set(pid, itself);

    timers.push(
      clock.after(`fake output ${bin}`, 0, () => {
        if (behaviour.stdout) out.write(behaviour.stdout);
        if (behaviour.stderr) err.write(behaviour.stderr);
        for (let left = behaviour.floods ?? 0; left > 0; left -= CHUNK) {
          out.write(Buffer.alloc(Math.min(left, CHUNK), "x"));
        }
        if (Number.isFinite(behaviour.runsFor)) {
          timers.push(
            clock.after(`fake run ${bin}`, behaviour.runsFor, () =>
              finish(behaviour.exitCode, null),
            ),
          );
        }
      }),
    );
    if (behaviour.stdin !== undefined) {
      inn.once("finish", () => {
        timers.push(ending(0));
      });
    }
    return child as unknown as SpawnedChild;
  }

  return {
    program: (match, behaviour) => void registered.push({ match, behaviour }),
    spawned,
    seedGroup: (pid, options) => {
      let over = false;
      groups.set(pid, {
        refuses: options?.refuses ?? false,
        ended: () => over,
        deliver: () => {},
      });
      return { end: () => void (over = true) };
    },
    spawn: start,
    signalGroup: (pid, sig) => {
      const group = groups.get(pid);
      if (group === undefined || group.ended()) return;
      if (group.refuses) throw errno("EPERM", "kill", String(-pid));
      group.deliver(sig);
    },
    groupGone: (pid) => groups.get(pid)?.ended() ?? true,
    signalJob: (pid, sig) => {
      const group = groups.get(pid);
      if (group === undefined || group.ended() || group.refuses) return false;
      if (sig !== 0) group.deliver(sig);
      return true;
    },
    signalProcess: (pid, sig) => {
      const child = processes.get(pid);
      if (child !== undefined && !child.ended()) child.deliver(sig);
    },
  };
}
