import { fakeSpawner, program, shell, exits, hangs, readsStdin } from "../../src/proc/spawner-fake";
import { turns } from "../../scripts/lib/draw-fixtures/fake-launcher";
import { heldClock } from "../helpers/held-clock";

describe("the fake spawner", () => {
  test("the most recent registration that matches serves a start", async () => {
    const clock = heldClock(new Date(0));
    const spawner = fakeSpawner(clock);
    spawner.program(shell("echo hi"), exits(1));
    spawner.program(shell("echo hi"), exits(0, "hi\n"));
    spawner.spawn("/bin/sh", ["-c", "echo hi"], {
      stdio: ["pipe", "pipe", "pipe"],
    });
    clock.advance(0);
    await turns();
    expect(spawner.spawned[0]!.ended).toEqual({ code: 0, signal: null });
  });

  test("a start is on record with its arguments, its pid and the signals it was sent", async () => {
    const clock = heldClock(new Date(0));
    const spawner = fakeSpawner(clock);
    spawner.program(shell("sleep 60"), hangs());
    const child = spawner.spawn("/bin/sh", ["-c", "sleep 60"], {
      cwd: "/tmp",
      stdio: ["pipe", "pipe", "pipe"],
    });
    spawner.signalGroup(child.pid!, "SIGTERM");
    clock.advance(0);
    await turns();
    expect(spawner.spawned).toHaveLength(1);
    expect(spawner.spawned[0]).toMatchObject({
      bin: "/bin/sh",
      args: ["-c", "sleep 60"],
      pid: child.pid,
      signals: ["SIGTERM"],
      ended: { code: null, signal: "SIGTERM" },
    });
  });

  test("a write to an exited echo program arms no more work", async () => {
    const clock = heldClock(new Date(0));
    const spawner = fakeSpawner(clock);
    spawner.program(program("echo-input"), readsStdin("echo"));
    const child = spawner.spawn("echo-input", [], {
      stdio: ["pipe", "pipe", "pipe"],
    });
    clock.advance(0);
    spawner.signalGroup(child.pid!, "SIGKILL");
    clock.advance(0);
    await turns();
    expect(child.signalCode).toBe("SIGKILL");
    expect(clock.pending()).toBe(0);
    const refused = Promise.withResolvers<Error | null | undefined>();
    expect(child.stdin!.write("never echoed", refused.resolve)).toBe(false);
    expect(await refused.promise).toMatchObject({ code: "ERR_STREAM_DESTROYED" });
    expect(spawner.spawned[0]!.stdin).toBe("");
    expect(clock.pending()).toBe(0);
  });

  test("a group whose members changed their uid refuses every signal", () => {
    const spawner = fakeSpawner(heldClock(new Date(0)));
    spawner.seedGroup(7, { refuses: true });
    expect(() => spawner.signalGroup(7, "SIGTERM")).toThrow(/EPERM/);
    expect(spawner.signalJob(7, "SIGTERM")).toBe(false);
    expect(spawner.groupGone(7)).toBe(false);
  });

  test("a group the test names is alive until the test ends it", () => {
    const spawner = fakeSpawner(heldClock(new Date(0)));
    const group = spawner.seedGroup(424242);
    expect(spawner.signalJob(424242, 0)).toBe(true);
    group.end();
    expect(spawner.signalJob(424242, 0)).toBe(false);
    expect(spawner.groupGone(424242)).toBe(true);
  });
});
