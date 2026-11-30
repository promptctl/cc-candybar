import {
  prepareIsolatedDaemonEnv,
  spawnDaemonWithEnv,
} from "../../helpers/spawn-isolated-daemon";
import { testDir } from "../../helpers/test-end";
import {
  listRegistryFiles,
  readRegistryEntry,
} from "../../../src/daemon/fork-bomb-breaker";
import type { ProcessIdentity } from "../../../src/daemon/process-fingerprint";

// [LAW:verifiable-goals] Integration proof for the daemon-side fork-bomb
// circuit breaker (brandon-daemon-lifecycle-gad.2): with a real, tiny ceiling
// and a real registry directory on disk, the (ceiling+1)th isolated daemon
// must refuse to boot — exiting with failure, never binding its own socket —
// and a dead sibling's stale registry entry must not permanently occupy a
// ceiling slot. The pure decision logic (decideBoot/countLiveEntries/
// admitDaemon) is exhaustively unit-tested in fork-bomb-breaker.test.ts; this
// file is the wiring proof and doubles as the CI regression gate the ticket's
// acceptance asks for ("a regression that lets the count run away fails CI").
//
// [LAW:one-source-of-truth] Every daemon boots through the suite's one
// isolated-daemon helper, so its readiness wait, its safe socket parent,
// and its diagnosis of a refusal (how far the socket got, how the process
// ended, the daemon's own log and stderr), are the suite's. How long a boot
// takes measures the machine's load, not the breaker, so nothing here times
// one.

const CEILING = 2;

// The registry this file's daemons share. The file's end removes it, after
// each test's end has stopped the daemons that test booted.
const registryDir = testDir("ccb-breaker-registry-");

// A daemon's environment, pointed at the shared registry under the tiny
// ceiling.
function fixture(): NodeJS.ProcessEnv {
  return {
    ...prepareIsolatedDaemonEnv("ccb-breaker").env,
    CC_CANDYBAR_DAEMON_REGISTRY_DIR: registryDir,
    CC_CANDYBAR_DAEMON_CEILING: String(CEILING),
  };
}

// Who the registry names now: the daemons that hold its slots.
const registered = (): ProcessIdentity[] =>
  listRegistryFiles(registryDir).flatMap((file) => {
    const entry = readRegistryEntry(file);
    return entry === null ? [] : [entry];
  });

describe("daemon-side fork-bomb circuit breaker (integration)", () => {
  // Four boots and a reap, each waiting until it is answered or the test ends:
  // four times a one-boot case's work, so the runner's bound on it is longer.
  jest.setTimeout(60_000);

  test("refuses the (ceiling+1)th isolated daemon; a dead sibling's slot is reclaimed", async () => {
    // Each entry names the process the test holds: the daemon is its child.
    const d1 = await spawnDaemonWithEnv(fixture());
    const first = registered();
    expect(first.map(({ pid }) => pid)).toEqual([d1.child.pid]);
    const d1Entry = first[0]!;
    const d2 = await spawnDaemonWithEnv(fixture());
    const added = registered().filter(({ pid }) => pid !== d1Entry.pid);
    expect(added.map(({ pid }) => pid)).toEqual([d2.child.pid]);
    const d2Entry = added[0]!;

    // Ceiling is full (2/2 live isolated daemons registered). The 3rd must
    // refuse: the helper's diagnosis says it never bound its socket, exited
    // with code 1, and quotes the daemon's log, which the log writes out as
    // the process exits, saying the breaker refused it.
    const d3Env = fixture();
    await expect(spawnDaemonWithEnv(d3Env)).rejects.toThrow(
      /no socket at .*; the process exited \(code 1\)[\s\S]*fork-bomb breaker: .*; refusing to boot/,
    );

    // Kill one of the two admitted daemons WITHOUT its graceful shutdown
    // path (SIGKILL — the runaway/OOM case this epic fights) so its
    // registry entry is left behind as a stale file: the exact condition
    // admitDaemon()'s sweep exists to reclaim. It is waited out as the
    // breaker reads it: a killed daemon stays a zombie, still live, until it
    // is reaped, and a reused pid with another start time is not it.
    expect(await d2.stop("SIGKILL")).toEqual({ code: null, signal: "SIGKILL" });
    expect(registered()).toContainEqual(d2Entry);

    // d3's own environment boots once a slot is free, so its refusal was the
    // ceiling's; and its admission swept d2's stale entry: the registry
    // names d1 and this one alone.
    const d4 = await spawnDaemonWithEnv(d3Env);
    const now = registered();
    expect(now).toHaveLength(2);
    expect(now).toContainEqual(d1Entry);
    expect(now.map(({ pid }) => pid)).toContain(d4.child.pid);
    expect(now).not.toContainEqual(d2Entry);
  });
});
