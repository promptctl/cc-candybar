// The readiness contract of scripts/lib/daemon/isolated.ts against real
// exits. The report's wording is held as a value in
// test/integration/spawn-isolated-daemon.test.ts, which says why no case here times anything.

import fs from "node:fs";
import net from "node:net";
import { once } from "node:events";
import { beforeEnd } from "../../../scripts/lib/before-end";
import { startDaemonWithEnv } from "../../../scripts/lib/daemon/isolated";
import { fromThePool } from "../../helpers/spawn-test-daemon";
import { untilTestEnds } from "../../helpers/test-end";
import path from "node:path";

import { encodeFrame } from "../../../src/daemon/foundations/protocol";
import { waitForExit } from "../../../scripts/lib/daemon/wire";
import {
  prepareIsolatedDaemonEnv,
  spawnDaemonWithEnv,
  type TestDaemonEnv,
} from "../../helpers/spawn-isolated-daemon";

// An isolated env whose socket parent is open to its group and world, which the
// daemon refuses before it binds anything
// (test/integration/process/daemon-boot-refusal.test.ts pins that refusal on
// the daemon's side).
function refusedEnv(): TestDaemonEnv {
  const iso = prepareIsolatedDaemonEnv("ccb-rdy");
  fs.chmodSync(iso.stateDir, 0o755);
  return iso;
}

// [LAW:behavior-not-structure] The claim is about the helper driving the real
// binary: a daemon that refuses to boot is reported as a refusal carrying its own
// reason, through the arm that only an observed exit can reach.
test("a daemon that refuses to boot is reported as a refusal, not as a timeout", async () => {
  const iso = refusedEnv();
  await expect(spawnDaemonWithEnv(iso.env)).rejects.toThrow(
    /the process exited \(code 1\)/,
  );
});

test("the refusal report names the phase and quotes the daemon's reason", async () => {
  const iso = refusedEnv();
  const failure = await spawnDaemonWithEnv(iso.env).then(
    () => new Error("spawnDaemonWithEnv resolved for a refusing daemon"),
    (e: Error) => e,
  );
  expect(failure.message).toContain("never got as far as binding");
  expect(failure.message).toMatch(
    /refusing to boot: Error: directory has unsafe permissions/,
  );
  // The arm for a wait that ended first is the one an exit excludes: seeing
  // it here would mean the helper waited out its test to learn what the
  // process had already told it.
  expect(failure.message).not.toContain("wait for it ended");
});

// A PINNED LIMIT, not a wish: readiness is "a daemon answers on this socket",
// never "the daemon this call spawned answers". Spawned against a socket a LIVE
// incumbent owns, the second daemon loses the EADDRINUSE arbitration and exits —
// and this still resolves, because the incumbent answers on the FIRST poll,
// before our own child has compiled far enough to decide anything. That is why
// the helper reads the child's exit only while nothing has answered yet: here an
// exit-based check would be a coin flip on scheduling. Closing it for real needs
// the answering daemon's identity on the wire; until then this test states the
// behaviour, so adding that identity becomes a visible, deliberate change.
test("a spawn against a live incumbent is accepted: the wire carries no identity", async () => {
  const iso = prepareIsolatedDaemonEnv("ccb-rdy2");
  // The incumbent, serving until the test's end stops it.
  await spawnDaemonWithEnv(iso.env);
  // Reaching the next line IS the claim: this resolves for a daemon that is on
  // its way out, because what answered was the incumbent.
  const loser = await spawnDaemonWithEnv(iso.env);
  expect(await waitForExit(loser.child)).toEqual({ code: 0, signal: null });
  expect(
    fs.readFileSync(path.join(iso.stateDir, "daemon.log"), "utf8"),
  ).toMatch(/EADDRINUSE: .+ exiting/);
});

test("ending startup closes the unanswered stats connection and releases the child's slot", async () => {
  const iso = prepareIsolatedDaemonEnv("ccb-held");
  const server = net.createServer();
  const end = new AbortController();
  const listening = once(server, "listening");
  server.listen(iso.sockPath);
  await listening;
  try {
    await untilTestEnds(async (owner) => {
      const bound = AbortSignal.any([end.signal, owner]);
      const peer = once(server, "connection", { signal: bound });
      let released = false;
      const starting = startDaemonWithEnv(
        iso.env,
        async () => {
          const slot = await fromThePool(bound)();
          return {
            release() {
              slot.release();
              released = true;
            },
          };
        },
        bound,
        () => ({
          bin: process.execPath,
          args: ["-e", "setInterval(() => {}, 60000)"],
        }),
      );
      const [sock] = (await Promise.race([
        peer,
        starting.then(async (daemon) => {
          await daemon.stop();
          throw new Error("startup succeeded without a stats request");
        }),
      ])) as [net.Socket];
      try {
        await once(sock, "data", { signal: bound });
        // A peer closing with an unread reply can reset this side on Linux.
        // In either case the close event proves the connection actually ended.
        let peerError: NodeJS.ErrnoException | undefined;
        sock.on("error", (error) => {
          peerError = error;
        });
        const closed = new Promise<void>((resolve) =>
          sock.once("close", () => resolve()),
        );
        // Both actions run in this turn. The client can read the reply only
        // after its owner has stopped waiting.
        sock.write(encodeFrame({ ok: true, output: "" }));
        end.abort(new Error("the owner ended during stats"));
        await Promise.all([
          expect(starting).rejects.toThrow(
            /bound .+ but never answered a stats round trip/,
          ),
          beforeEnd(closed, owner),
        ]);
        if (peerError) expect(peerError.code).toBe("ECONNRESET");
        expect(released).toBe(true);
      } finally {
        end.abort();
        sock.destroy();
        await starting.then(
          (daemon) => daemon.stop(),
          () => {},
        );
      }
    }, "the unanswered stats request to disconnect and the daemon to stop");
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
});
