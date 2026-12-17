import { eventually, testChanges } from "../helpers/test-end";
import type { Behaviour } from "../../src/proc/spawner-fake";
import type { SpawnedChild, Spawner } from "../../src/proc/spawner";
import type { SpawnOptions } from "node:child_process";

// A program a subject can start: what to hand `spawn`.
export interface Program {
  readonly bin: string;
  readonly args: readonly string[];
}

// What a test of a Spawner needs from its subject. Behaviours are stated as
// data; the real spawner realises each as a `/bin/sh` script, the fake as a
// registration, so one set of cases runs on both. A fake supplies the clock its case can advance.
export interface Subject {
  readonly spawner: Spawner;
  readonly realise: (behaviour: Behaviour) => Program;
  // A program that does not exist on the subject's machine.
  readonly missing: Program;
  readonly monotonic: () => number;
  readonly advance?: (ms: number) => Promise<void>;
}

interface Watched {
  readonly child: SpawnedChild;
  readonly changes: ReturnType<typeof testChanges>;
  stdout: string;
  stderr: string;
  // In arrival order: `data`, `exit`, `close`, `error`.
  readonly events: string[];
  exit: { code: number | null; signal: NodeJS.Signals | null } | null;
  error: (Error & { code?: string }) | null;
}

// [LAW:one-source-of-truth] What a Spawner promises, stated once. The fake
// (test/contract/unit/spawner-fake.test.ts) and the real one
// (test/contract/system-spawner.test.ts) both run it, so a launch decision
// that a unit test proves over the fake holds over a real child too. Real time
// forbids exact figures: a case asserts an order or an outcome, never a duration.
export function spawnerContract(name: string, make: () => Subject): void {
  describe(`${name} is a Spawner`, () => {
    const started: SpawnedChild[] = [];
    afterEach(() => {
      // A hung child is ended by its group, as a launch ends it.
      for (const child of started.splice(0)) {
        if (child.pid !== undefined) {
          subject?.spawner.signalGroup(child.pid, "SIGKILL");
          subject?.spawner.signalProcess(child.pid, "SIGKILL");
        }
      }
    });
    let subject: Subject | undefined;

    function begin(behaviour: Behaviour): Watched {
      subject = make();
      return start(subject, subject.realise(behaviour));
    }

    function start(
      s: Subject,
      program: Program,
      options: SpawnOptions = {
        detached: true,
        stdio: ["pipe", "pipe", "pipe"],
      },
    ): Watched {
      const child = s.spawner.spawn(program.bin, program.args, options);
      started.push(child);
      const w: Watched = {
        child,
        changes: testChanges(),
        stdout: "",
        stderr: "",
        events: [],
        exit: null,
        error: null,
      };
      child.stdout?.on("data", (b: Buffer) => {
        w.stdout += b.toString();
        w.events.push("data");
        w.changes.notify();
      });
      child.stderr?.on("data", (b: Buffer) => (w.stderr += b.toString()));
      child.once("exit", (code, signal) => {
        w.exit = { code, signal };
        w.events.push("exit");
        w.changes.notify();
      });
      child.once("close", () => {
        w.events.push("close");
        w.changes.notify();
      });
      child.once("error", (e) => {
        w.error = e;
        w.events.push("error");
        w.changes.notify();
      });
      return w;
    }

    async function observed(
      w: Watched,
      what: string,
      reached: () => boolean,
    ): Promise<void> {
      if (subject!.advance) {
        await subject!.advance(0);
        if (!reached())
          throw new Error(
            `the fake had no ${what} at the time the case advanced to`,
          );
        return;
      }
      await w.changes.waitFor(reached, what);
    }

    // [LAW:behavior-not-structure] A retained pipe handle exposes the same
    // refusal as Node, including whether its writer had already sent EOF.
    async function expectClosedInput(
      w: Watched,
      code: "ERR_STREAM_DESTROYED" | "ERR_STREAM_WRITE_AFTER_END",
    ): Promise<void> {
      const input = w.child.stdin!;
      const replied = Promise.withResolvers<Error | null | undefined>();
      expect(input.write("after close", replied.resolve)).toBe(false);
      expect(await replied.promise).toMatchObject({ code });
      expect(input.destroyed).toBe(true);
      expect(input.writable).toBe(false);
    }

    const hung = (): Behaviour => ({ runsFor: Infinity, exitCode: 0 });

    test("a program that exits reports its code, and its output arrives before its close", async () => {
      const w = begin({ runsFor: 0, exitCode: 3, stdout: "out", stderr: "err" });
      await observed(w, "close", () => w.events.includes("close"));
      expect(w.exit).toEqual({ code: 3, signal: null });
      expect(w.child.exitCode).toBe(3);
      expect(w.stdout).toBe("out");
      expect(w.stderr).toBe("err");
      await expectClosedInput(w, "ERR_STREAM_DESTROYED");
      expect(w.events.indexOf("exit")).toBeLessThan(w.events.indexOf("close"));
      expect(w.events.indexOf("data")).toBeLessThan(w.events.indexOf("close"));
    });

    test("a program that runs for a while is still running before that, and exits after", async () => {
      subject = make();
      const duration = 300;
      const program = subject.realise({ runsFor: duration, exitCode: 0 });
      const from = subject.monotonic();
      const w = start(subject, program);
      if (subject.advance) {
        await subject.advance(duration - 1);
        expect(w.exit).toBeNull();
        await subject.advance(1);
      }
      await observed(w, "the timed program's exit", () => w.exit !== null);
      expect(subject.monotonic() - from).toBeGreaterThanOrEqual(duration);
      expect(w.exit).toEqual({ code: 0, signal: null });
    });

    test("a signal to the group ends a program that has no answer, and says which", async () => {
      const w = begin(hung());
      await subject!.advance?.(0);
      expect(w.exit).toBeNull();
      subject!.spawner.signalGroup(w.child.pid!, "SIGTERM");
      await observed(w, "exit", () => w.exit !== null);
      expect(w.exit).toEqual({ code: null, signal: "SIGTERM" });
      expect(w.child.signalCode).toBe("SIGTERM");
    });

    test("a program that ignores a signal outlives it, and the next one ends it", async () => {
      // [LAW:no-ambient-temporal-coupling] The program publishes readiness
      // after installing the ignore; only it can echo a challenge sent later.
      const w = begin({
        ...hung(),
        ignores: ["SIGTERM"],
        stdout: "ready\n",
        stdin: "echo",
      });
      await observed(
        w,
        "SIGTERM ignore installed",
        () => w.stdout === "ready\n",
      );
      subject!.spawner.signalGroup(w.child.pid!, "SIGTERM");
      const written = Promise.withResolvers<Error | null | undefined>();
      expect(w.child.stdin!.write("after TERM\n", written.resolve)).toBe(true);
      expect((await written.promise) ?? null).toBeNull();
      await observed(w, "the live child answered after TERM", () =>
        w.stdout.includes("after TERM\n"),
      );
      subject!.spawner.signalGroup(w.child.pid!, "SIGKILL");
      await observed(w, "SIGKILL closed the child", () =>
        w.events.includes("close"),
      );
      expect(w.exit).toEqual({ code: null, signal: "SIGKILL" });
      expect(w.child.signalCode).toBe("SIGKILL");
      await expectClosedInput(w, "ERR_STREAM_DESTROYED");
    });

    test("a group is not gone while its program runs, and is once it has ended", async () => {
      const w = begin(hung());
      await subject!.advance?.(0);
      const { spawner } = subject!;
      const pid = w.child.pid!;
      expect(spawner.groupGone(pid)).toBe(false);
      expect(spawner.signalJob(pid, 0)).toBe(true);
      spawner.signalGroup(pid, "SIGKILL");
      await observed(w, "the child's exit", () => w.exit !== null);
      if (subject!.advance) expect(spawner.groupGone(pid)).toBe(true);
      else
        await eventually(
          () => spawner.groupGone(pid),
          "the process group to end",
        );
      expect(spawner.signalJob(pid, 0)).toBe(false);
    });

    test("a signal to a group that never was is no failure, and a job signal says no", () => {
      subject = make();
      expect(() => subject!.spawner.signalGroup(2_000_000_000, "SIGTERM")).not.toThrow();
      expect(subject.spawner.groupGone(2_000_000_000)).toBe(true);
      expect(subject.spawner.signalJob(2_000_000_000, "SIGTERM")).toBe(false);
    });

    test("a program started in its starter's group leads none, and a signal to it ends it, saying which", async () => {
      subject = make();
      const w = start(subject, subject.realise(hung()), {
        detached: false,
        stdio: "ignore",
      });
      await subject.advance?.(0);
      const pid = w.child.pid!;
      expect(w.exit).toBeNull();
      expect(subject.spawner.signalJob(pid, 0)).toBe(false);
      subject.spawner.signalProcess(pid, "SIGTERM");
      await observed(w, "exit", () => w.exit !== null);
      expect(w.exit).toEqual({ code: null, signal: "SIGTERM" });
    });

    test("a signal to a process that never was is no failure", () => {
      subject = make();
      expect(() =>
        subject!.spawner.signalProcess(2_000_000_000, "SIGTERM"),
      ).not.toThrow();
    });

    test("a program that does not exist has no pid, and says it is missing", async () => {
      subject = make();
      const w = start(subject, subject.missing);
      await observed(w, "error", () => w.error !== null);
      expect(w.child.pid).toBeUndefined();
      expect(w.error!.code).toBe("ENOENT");
      await observed(w, "failed spawn closed", () => w.events.includes("close"));
      await expectClosedInput(w, "ERR_STREAM_DESTROYED");
    });

    test("what is written to a program's stdin reaches it, and its end is seen", async () => {
      const w = begin({ ...hung(), stdin: "echo" });
      w.child.stdin!.end("hello");
      await observed(w, "echo closed after EOF", () =>
        w.events.includes("close"),
      );
      await expectClosedInput(w, "ERR_STREAM_WRITE_AFTER_END");
      expect(w.stdout).toBe("hello");
      expect(w.exit).toEqual({ code: 0, signal: null });
    });

    test("a program that reads stdin to its end exits with it", async () => {
      const w = begin({ ...hung(), stdin: "until-end" });
      await subject!.advance?.(0);
      expect(w.exit).toBeNull();
      w.child.stdin!.end();
      await observed(w, "exit", () => w.exit !== null);
      expect(w.exit).toEqual({ code: 0, signal: null });
    });

    test("a program that writes a lot delivers every byte", async () => {
      const w = begin({ ...hung(), floods: 200_000 });
      await observed(w, "all the bytes", () => w.stdout.length >= 200_000);
      expect(w.stdout.length).toBe(200_000);
    });
  });
}
