// [LAW:verifiable-goals] A feeder's life over its place (src/feeder/hold.ts):
// it relays while a process it was started for runs and ends once none does,
// stands down for another feeder that holds the place, delivers nothing
// while an older feeder's deliveries are still in flight, and hands over to
// the installed bundle. Every ordering is forced through the place's state,
// with the clock held and a gate in the run's fake.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { heldClock } from "../helpers/held-clock";
import { turns } from "../../scripts/lib/draw-fixtures/fake-launcher";
import { fakeProbe, type FakeProbe } from "../../src/proc/process-probe-fake";
import {
  holdPlace,
  PASS_MS,
  type FeederRun,
  type HoldEnd,
} from "../../src/feeder/hold";
import {
  feederPlace,
  readFeeders,
  readLease,
  readStarts,
  register,
  writeLease,
  writeStart,
  type FeederPlace,
  type Named,
} from "../../src/feeder/place";
import type { StartOutcome } from "../../src/feeder/start";

const SELF: Named = { pid: 500, startTime: "self" };
const OTHER: Named = { pid: 600, startTime: "other" };
const MUSE: Named = { pid: 700, startTime: "muse" };

// A run whose passes the case can see and hold open: each pass records the
// processes it was handed and, while `gate` is set, leaves a delivery in
// flight until the case opens it.
function recordingRun() {
  const passes: number[][] = [];
  let open: (() => void) | null = null;
  let inFlight: Promise<void> = Promise.resolve();
  const run: FeederRun = {
    pass: async (running) => {
      passes.push(running.map((p) => p.pid));
    },
    settled: () => inFlight,
  };
  const gate = (): void => {
    inFlight = new Promise((resolve) => (open = resolve));
  };
  return { run, passes, gate, release: () => open?.() };
}

function setUp() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ccb-feeder-hold-"));
  const place = feederPlace(dir);
  const probe = fakeProbe();
  probe.start(SELF.pid, SELF.startTime);
  const clock = heldClock(new Date(0));
  const lines: string[] = [];
  let installed: string | null = null;
  let handOver: StartOutcome = { kind: "started" };
  const handed: number[] = [];
  const { run, passes, gate, release } = recordingRun();
  let end: HoldEnd | null = null;
  const hold = (): void =>
    void holdPlace(
      {
        probe,
        clock,
        self: SELF,
        bundleChange: () => installed,
        handOver: () => {
          handed.push(1);
          return handOver;
        },
        log: (_level, line) => void lines.push(line),
      },
      place,
      run,
    ).then((e) => (end = e));
  const step = async (): Promise<void> => {
    await turns();
    await clock.settle(PASS_MS);
    await turns();
  };
  return {
    dir,
    place,
    probe,
    lines,
    passes,
    gate,
    release,
    hold,
    step,
    handed,
    end: () => end,
    changeBundle: (stamp = "v2") => (installed = stamp),
    refuseHandOver: () => (handOver = { kind: "refused", reason: "no" }),
  };
}

const started = (place: FeederPlace, probe: FakeProbe, process: Named) => {
  probe.start(process.pid, process.startTime);
  writeStart(place, process);
};

let dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
  dirs = [];
});
const made = () => {
  const s = setUp();
  dirs.push(s.dir);
  return s;
};

test("relays the processes it was started for while they run, then says it ends and ends", async () => {
  const s = made();
  started(s.place, s.probe, MUSE);
  s.hold();
  await s.step();
  expect(s.passes.at(-1)).toEqual([MUSE.pid]);
  expect(readLease(s.place)).toMatchObject({ state: "holding", feeder: SELF });
  expect(readFeeders(s.place).named).toEqual([SELF]);
  s.probe.end(MUSE.pid);
  await s.step();
  expect(s.end()).toEqual({ kind: "idle" });
  expect(readLease(s.place)).toMatchObject({ state: "ending", feeder: SELF });
  // Its registration is gone, and so is the start of a process that exited.
  expect(readFeeders(s.place).named).toEqual([]);
  expect(readStarts(s.place).named).toEqual([]);
});

test("holds on when a start lands between saying it ends and its last look", async () => {
  const s = made();
  started(s.place, s.probe, MUSE);
  s.hold();
  await s.step();
  // The start's process is written before the feeder looks again.
  s.probe.end(MUSE.pid);
  const next: Named = { pid: 701, startTime: "next" };
  started(s.place, s.probe, next);
  await s.step();
  expect(s.end()).toBeNull();
  expect(s.passes.at(-1)).toEqual([next.pid]);
  expect(readLease(s.place)).toMatchObject({ state: "holding", feeder: SELF });
});

test("stands down for another feeder that holds the place, once its own deliveries settle", async () => {
  const s = made();
  started(s.place, s.probe, MUSE);
  s.hold();
  await s.step();
  s.gate();
  s.probe.start(OTHER.pid, OTHER.startTime);
  register(s.place, OTHER);
  writeLease(s.place, "holding", OTHER);
  await s.step();
  // Still registered: a delivery of its own is in flight.
  expect(s.end()).toBeNull();
  expect(readFeeders(s.place).named).toContainEqual(SELF);
  s.release();
  await turns();
  expect(s.end()).toEqual({ kind: "taken", by: OTHER });
  expect(readFeeders(s.place).named).toEqual([OTHER]);
});

test("delivers nothing while an older feeder still runs, then takes over", async () => {
  const s = made();
  started(s.place, s.probe, MUSE);
  // The older feeder said it ends and has not yet exited.
  s.probe.start(OTHER.pid, OTHER.startTime);
  register(s.place, OTHER);
  writeLease(s.place, "ending", OTHER);
  s.hold();
  await s.step();
  await s.step();
  expect(s.passes).toEqual([]);
  expect(readLease(s.place)).toMatchObject({ state: "holding", feeder: SELF });
  s.probe.end(OTHER.pid);
  await s.step();
  expect(s.passes).toEqual([[MUSE.pid]]);
});

test("takes a place whose lease names a feeder that has exited", async () => {
  const s = made();
  started(s.place, s.probe, MUSE);
  writeLease(s.place, "holding", OTHER);
  s.hold();
  await s.step();
  expect(s.passes.at(-1)).toEqual([MUSE.pid]);
});

test.each([
  ["broken JSON", "{"],
  ["JSON null", "null"],
  ["a state no build knows", JSON.stringify({ ...OTHER, state: "paused" })],
  ["no start time", JSON.stringify({ pid: OTHER.pid, state: "holding" })],
])(
  "replaces a lease that names no feeder (%s), and says so once",
  async (_label, text) => {
    const s = made();
    started(s.place, s.probe, MUSE);
    fs.writeFileSync(path.join(s.dir, "lease.json"), text);
    s.hold();
    await s.step();
    expect(s.end()).toBeNull();
    expect(s.passes.at(-1)).toEqual([MUSE.pid]);
    expect(readLease(s.place)).toMatchObject({
      state: "holding",
      feeder: SELF,
    });
    expect(s.lines.filter((l) => l.includes("lease named no feeder"))).toHaveLength(1);
  },
);

test.each(["starts", "feeders"])(
  "leaves an entry of %s that names no process as it is, holds nothing by it, and says so once",
  async (dir) => {
    const s = made();
    started(s.place, s.probe, MUSE);
    fs.mkdirSync(path.join(s.dir, dir), { recursive: true });
    const stray = path.join(s.dir, dir, `${OTHER.pid}.json`);
    fs.writeFileSync(stray, "{");
    // The pid its name begins with runs, and is still nobody's.
    s.probe.start(OTHER.pid, OTHER.startTime);
    s.hold();
    await s.step();
    expect(s.passes.at(-1)).toEqual([MUSE.pid]);
    expect(fs.existsSync(stray)).toBe(true);
    expect(s.lines.filter((l) => l.includes(`${stray} names no process`))).toHaveLength(1);
  },
);

// A directory where a file is read gives a read that fails for a reason
// other than absence, with nothing faked.
test.each([
  ["its lease", "lease.json"],
  ["its starts", "starts"],
])(
  "acts on nothing of %s it cannot read, says so while it lasts, and steps again",
  async (_label, name) => {
    const s = made();
    started(s.place, s.probe, MUSE);
    s.hold();
    await s.step();
    const relayed = s.passes.length;
    const file = path.join(s.dir, name);
    const breakIt = (): void => {
      // A lease that is a directory, or starts that are a file.
      fs.rmSync(file, { recursive: true, force: true });
      if (name === "lease.json") fs.mkdirSync(file);
      else fs.writeFileSync(file, "");
    };
    const unread = () =>
      s.lines.filter((l) => l.includes("could not read its place"));
    breakIt();
    await s.step();
    await s.step();
    expect(s.end()).toBeNull();
    expect(s.passes).toHaveLength(relayed);
    expect(unread()).toHaveLength(1);
    // Read again, the place relays as before, and says so.
    fs.rmSync(file, { recursive: true, force: true });
    started(s.place, s.probe, MUSE);
    await s.step();
    expect(s.passes.at(-1)).toEqual([MUSE.pid]);
    expect(s.lines).toContain("its place reads again");
    // The same failure, come back, is said again.
    breakIt();
    await s.step();
    expect(unread()).toHaveLength(2);
  },
);

// A defect is no read to wait out: the feeder ends failed, so the next
// start replaces it rather than finding it holding.
test("ends failed on a throw that is no failed read of its place", async () => {
  const s = made();
  started(s.place, s.probe, MUSE);
  const clock = heldClock(new Date(0));
  const end = holdPlace(
    {
      probe: s.probe,
      clock,
      self: SELF,
      bundleChange: () => {
        throw new Error("a defect");
      },
      handOver: () => ({ kind: "started" }),
      log: () => {},
    },
    s.place,
    { pass: async () => {}, settled: async () => {} },
  );
  await expect(end).resolves.toMatchObject({
    kind: "failed",
    reason: expect.stringContaining("a defect"),
  });
  expect(readFeeders(s.place).named).toEqual([]);
});

test("forgets the start of a process that exited, never a start another process made under its pid", async () => {
  const s = made();
  started(s.place, s.probe, MUSE);
  // MUSE exits and a new process takes its pid and records its own start,
  // before the feeder first looks.
  s.probe.end(MUSE.pid);
  const reused: Named = { pid: MUSE.pid, startTime: "reused" };
  started(s.place, s.probe, reused);
  s.hold();
  await s.step();
  expect(readStarts(s.place).named).toEqual([reused]);
  expect(s.passes.at(-1)).toEqual([reused.pid]);
});

test("hands over to the installed bundle, and holds on when the hand-over is refused", async () => {
  const s = made();
  started(s.place, s.probe, MUSE);
  s.hold();
  await s.step();
  s.refuseHandOver();
  s.changeBundle();
  await s.step();
  expect(s.end()).toBeNull();
  expect(s.lines.join("\n")).toContain("could not take over");
  expect(readLease(s.place)).toMatchObject({ state: "holding", feeder: SELF });
  // The same install is not tried again, nor said again; a new one is.
  await s.step();
  await s.step();
  expect(s.handed).toEqual([1]);
  expect(s.lines.filter((l) => l.includes("could not take over"))).toHaveLength(1);
  s.changeBundle("v3");
  await s.step();
  expect(s.handed).toEqual([1, 1]);
  const s2 = made();
  started(s2.place, s2.probe, MUSE);
  s2.changeBundle();
  s2.hold();
  await s2.step();
  expect(s2.handed).toEqual([1]);
  expect(s2.end()).toEqual({ kind: "handed-over" });
  expect(readLease(s2.place)).toMatchObject({ state: "ending", feeder: SELF });
});

test("runs the next pass after a thrown one, and never two at once", async () => {
  const s = made();
  started(s.place, s.probe, MUSE);
  let calls = 0;
  let inPass = 0;
  let overlapped = false;
  let finish: () => void = () => {};
  const { holdPlace: hold } = await import("../../src/feeder/hold");
  const clock = heldClock(new Date(0));
  void hold(
    {
      probe: s.probe,
      clock,
      self: SELF,
      bundleChange: () => null,
      handOver: () => ({ kind: "started" }),
      log: (_level, line) => void s.lines.push(line),
    },
    s.place,
    {
      pass: async () => {
        calls++;
        inPass++;
        overlapped ||= inPass > 1;
        try {
          if (calls === 1) throw new Error("bad pass");
          if (calls === 2) await new Promise<void>((r) => (finish = r));
        } finally {
          inPass--;
        }
      },
      settled: async () => {},
    },
  );
  await turns();
  await clock.settle(PASS_MS);
  await turns();
  expect(calls).toBe(2);
  // The second pass is held open: time passing starts no third.
  await clock.settle(PASS_MS * 3);
  await turns();
  expect(calls).toBe(2);
  finish();
  await turns();
  await clock.settle(PASS_MS);
  await turns();
  expect(calls).toBe(3);
  expect(overlapped).toBe(false);
  expect(s.lines.join("\n")).toContain("bad pass");
});

test("ends failed, never rejecting, when its deliveries fail to settle, and unregisters", async () => {
  const s = made();
  started(s.place, s.probe, MUSE);
  const clock = heldClock(new Date(0));
  const end = holdPlace(
    {
      probe: s.probe,
      clock,
      self: SELF,
      bundleChange: () => null,
      handOver: () => ({ kind: "started" }),
      log: () => {},
    },
    s.place,
    {
      pass: async () => {},
      settled: async () => {
        throw new Error("settling broke");
      },
    },
  );
  await turns();
  s.probe.end(MUSE.pid);
  await clock.settle(PASS_MS);
  await turns();
  await expect(end).resolves.toMatchObject({
    kind: "failed",
    reason: expect.stringContaining("settling broke"),
  });
  expect(readFeeders(s.place).named).toEqual([]);
});
