import net from "node:net";
import { systemTimekeeper } from "../../scripts/lib/system-clock";
import { timekeeperContract } from "../contract/timekeeper.contract";

timekeeperContract(
  "the system timekeeper",
  () => ({
    clock: systemTimekeeper,
    settle: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  }),
  () => {
    jest.useFakeTimers();
    return {
      clock: systemTimekeeper,
      settle: async (ms) => { jest.advanceTimersByTime(ms); },
      restore: () => { jest.useRealTimers(); },
    };
  },
);

describe("the system timekeeper", () => {
  test("a real Node timer can cross its next tick without a multi-week task firing", async () => {
    const ran = jest.fn();
    const duration = 600 * 60 * 60 * 1000;
    const once = systemTimekeeper.after("long expiry", duration, ran);
    const interval = systemTimekeeper.every("long refresh", duration, ran);
    try {
      await new Promise<void>((resolve) => setTimeout(resolve, 15));
      expect(ran).not.toHaveBeenCalled();
    } finally {
      once();
      interval();
    }
  });

  // [LAW:no-ambient-temporal-coupling] The ordering `defer` promises, on the
  // machine's loop: a timer due while the loop was held runs first, then the
  // input that arrived meanwhile is read, then the run it deferred. The
  // daemon's request backstop relies on it (src/daemon/connection.ts).
  test("a run a timer defers comes after the input already waiting on a socket", async () => {
    const ran: string[] = [];
    const heard = Promise.withResolvers<net.Socket>();
    const server = net.createServer((conn) => {
      conn.on("data", () => ran.push("input"));
      heard.resolve(conn);
    });
    await new Promise<void>((listening) =>
      server.listen(0, "127.0.0.1", listening),
    );
    const client = net.connect((server.address() as net.AddressInfo).port, "127.0.0.1");
    // Both ends are up before the write, so its bytes are in the kernel when
    // the loop is held.
    const [conn] = await Promise.all([
      heard.promise,
      new Promise<void>((connected) => client.once("connect", connected)),
    ]);
    const deferred = Promise.withResolvers<void>();
    try {
      systemTimekeeper.after("test task", 1, () => {
        ran.push("timer");
        systemTimekeeper.defer("test task", () => {
          ran.push("deferred");
          deferred.resolve();
        });
      });
      client.write("x");
      // The loop is held past the timer's moment with the input unread.
      const held = systemTimekeeper.monotonic();
      while (systemTimekeeper.monotonic() - held < 10);
      await deferred.promise;
      expect(ran).toEqual(["timer", "input", "deferred"]);
    } finally {
      client.destroy();
      conn.destroy();
      await new Promise((closed) => server.close(closed));
    }
  });

  test("a timer set to leave the process alone does not hold the loop", () => {
    const set = jest.spyOn(globalThis, "setTimeout");
    const clear = systemTimekeeper.after("test task", 60_000, () => undefined, {
      unref: true,
    });
    const held = systemTimekeeper.after("test task", 60_000, () => undefined);
    const [unref, ref] = set.mock.results.map(
      (r) => r.value as NodeJS.Timeout,
    );
    set.mockRestore();
    clear();
    held();
    expect(unref!.hasRef()).toBe(false);
    expect(ref!.hasRef()).toBe(true);
  });
});
