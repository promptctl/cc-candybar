// [LAW:verifiable-goals] A feeder's start (src/feeder/start.ts), as a launch
// and an agent's own hook both make it: it records its process, starts a
// feeder in install's recorded environment unless one holds the place, and
// refuses, in the place's own log too, what it cannot record. Whoever
// starts it, the feeder runs in the record's environment alone.

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { PROCESS_MAIN } from "../helpers/process-main";
import { heldClock } from "../helpers/held-clock";
import { fakeLauncher } from "../../scripts/lib/draw-fixtures/fake-launcher";
import { program, hangs } from "../../src/proc/spawner-fake";
import { fakeProbe } from "../../src/proc/process-probe-fake";
import { MUSE_AGENT_DEF } from "../../src/agents/muse";
import type { ShippedFeeder } from "../../src/agents/types";
import { hostBundlePath } from "../../src/daemon/paths";
import { hostBundleRecordText } from "../../src/daemon/host-bundle";
import {
  startFeeder,
  type StartWorld,
  type Told,
} from "../../src/feeder/start";
import { refusalFile } from "../../src/daemon/feeder-refusals";
import { feederRefusalsDir } from "../../src/daemon/paths";
import type { Host } from "../../src/host";
import { feederWords, feedWords, runFeed } from "../../src/feeder/run";
import { museFeederInstall } from "../../src/install/targets";
import { appendFeederLog } from "../../src/feeder/log";
import { MAX_BYTES } from "../../src/daemon/log";
import {
  feederPlace,
  readStarts,
  recordedEnvironment,
  recordText,
  writeLease,
} from "../../src/feeder/place";

const MUSE_PID = 700;
const FEEDER = { pid: 600, startTime: "feeder" };
const feeder = (MUSE_AGENT_DEF.client as { shipped: ShippedFeeder }).shipped;

function setUp() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ccb-feeder-start-"));
  const dataDir = path.join(root, "data", "muse");
  const place = feederPlace(feeder.placeOf(dataDir));
  const state = path.join(root, "state");
  // What install recorded: the machine's places, and its own state directory.
  const record = { HOME: root, PATH: "/bin", XDG_STATE_HOME: state };
  const bundle = path.join(root, "dist", "index.mjs");
  const clock = heldClock(new Date(0));
  const fake = fakeLauncher(clock, {
    ...PROCESS_MAIN,
    // The starter's own environment, a person's or Muse's hook's.
    inherited: { PATH: "/starter/bin", TOKEN: "private", TERM: "xterm-kitty" },
    signal: new AbortController().signal,
  });
  fake.spawner.program(program("node"), hangs());
  // `feed` starts a feeder under its own interpreter.
  fake.spawner.program(program(process.execPath), hangs());
  const probe = fakeProbe();
  probe.start(MUSE_PID, "muse");
  const install = (): void => {
    // As install's transaction writes it.
    fs.mkdirSync(place.dir, { recursive: true });
    fs.writeFileSync(place.record, recordText(record));
    fs.mkdirSync(path.dirname(bundle), { recursive: true });
    fs.writeFileSync(bundle, "");
    const host = { env: record, home: root, tmp: root };
    fs.mkdirSync(path.dirname(hostBundlePath(host)), { recursive: true });
    fs.writeFileSync(hostBundlePath(host), hostBundleRecordText(bundle));
  };
  // Each daemon a start told, by the environment that names it, and what
  // the daemon answers: none listens unless a case says one does.
  const told: Host["env"][] = [];
  const daemon: { answer: Told } = {
    answer: { kind: "untold", reason: "nothing listens at the socket" },
  };
  // The starter's own machine: Muse's hook's, which names no state directory.
  const world: StartWorld = {
    host: { env: { HOME: root }, home: root, tmp: root },
    probe,
    launcher: fake.launcher,
    clock,
    node: "node",
    tell: async (at) => {
      told.push(at.env);
      return daemon.answer;
    },
  };
  const start = () => startFeeder(world, feeder, MUSE_PID, dataDir);
  return {
    root,
    dataDir,
    place,
    record,
    bundle,
    fake,
    probe,
    install,
    start,
    world,
    told,
    daemon,
    // Where a start leaves its refusal for the daemon its record names, and
    // for the one the starter's own environment names.
    recordedRefusal: refusalFile(
      feederRefusalsDir({ env: record, home: root, tmp: root }),
      place.dir,
    ),
    ownRefusal: refusalFile(feederRefusalsDir(world.host), place.dir),
  };
}

let roots: string[] = [];
afterEach(() => {
  for (const root of roots) fs.rmSync(root, { recursive: true, force: true });
  roots = [];
});
const made = () => {
  const s = setUp();
  roots.push(s.root);
  return s;
};

test("starts a feeder in install's recorded environment alone, from the home, running the recorded bundle", async () => {
  const s = made();
  s.install();
  expect(await s.start()).toEqual({ kind: "started" });
  expect(readStarts(s.place).named).toEqual([
    { pid: MUSE_PID, startTime: "muse" },
  ]);
  const [spawned] = s.fake.started();
  expect(spawned!.args).toEqual([
    s.bundle,
    "muse-feed",
    "--data-dir",
    s.dataDir,
  ]);
  expect(spawned!.options).toMatchObject({ cwd: s.root, detached: true });
  // Nothing of the starter's own environment: a feeder relays many sessions.
  const { __CF_USER_TEXT_ENCODING, ...env } = spawned!.options.env as Record<
    string,
    string
  >;
  expect(env).toEqual(s.record);
});

test("starts none while a feeder holds the place, and one when the holder says it ends", async () => {
  const s = made();
  s.install();
  s.probe.start(FEEDER.pid, FEEDER.startTime);
  writeLease(s.place, "holding", FEEDER);
  expect(await s.start()).toEqual({ kind: "held", feeder: FEEDER });
  expect(s.fake.started()).toEqual([]);
  writeLease(s.place, "ending", FEEDER);
  expect(await s.start()).toEqual({ kind: "started" });
  // Every start is said, so a hook that ran is told from one that never did.
  const log = fs.readFileSync(s.place.log, "utf8");
  expect(log).toContain(`start for ${MUSE_PID}: held by feeder ${FEEDER.pid}`);
  expect(log).toContain(`start for ${MUSE_PID}: started a feeder`);
});

test("starts a feeder over a lease that names none, and never rejects", async () => {
  const s = made();
  s.install();
  fs.writeFileSync(path.join(s.place.dir, "lease.json"), "null");
  expect(await s.start()).toEqual({ kind: "started" });
  // A start that throws inside comes back as a refusal: a launch holds its
  // start's promise for the agent's whole life.
  s.probe.startTime = async () => {
    throw new Error("probe broke");
  };
  const outcome = await s.start();
  expect(outcome).toMatchObject({ kind: "refused" });
  expect((outcome as { reason: string }).reason).toContain("probe broke");
});

// A directory where the lease is gives a read that fails for a reason other
// than absence, with nothing faked: no start can say whether a feeder holds.
test("refuses a start whose lease cannot be read, and starts no feeder", async () => {
  const s = made();
  s.install();
  fs.mkdirSync(path.join(s.place.dir, "lease.json"));
  const outcome = await s.start();
  expect(outcome).toMatchObject({ kind: "refused" });
  expect((outcome as { reason: string }).reason).toContain("EISDIR");
  expect(s.fake.started()).toEqual([]);
});

test("refuses a place install never recorded, and says so in the place's log", async () => {
  const s = made();
  const outcome = await s.start();
  expect(outcome).toMatchObject({ kind: "refused" });
  expect((outcome as { reason: string }).reason).toContain(
    "cc-candybar install",
  );
  expect(fs.readFileSync(s.place.log, "utf8")).toContain(
    `start for ${MUSE_PID}: refused`,
  );
  // It names the data directory it looked for, which install's own
  // environment may not name.
  expect((outcome as { reason: string }).reason).toContain(s.dataDir);
  expect(s.fake.started()).toEqual([]);
});

test("refuses a process whose start time cannot be read, recording nothing", async () => {
  const s = made();
  s.install();
  s.probe.start(MUSE_PID, null);
  expect(await s.start()).toMatchObject({ kind: "refused" });
  expect(readStarts(s.place).named).toEqual([]);
});

test("a launch and Muse's hook name one place for one data directory", () => {
  // A launch reads Muse's data directory from the person's environment; the
  // hook is handed its MUSE_PLUGIN_DATA_DIR, `<data dir>/plugins/data/
  // cc-candybar` (checked live on Muse 1.5.1, under XDG_DATA_HOME=/x).
  const launched = MUSE_AGENT_DEF.dataDirOf(
    { XDG_DATA_HOME: "/x", HOME: "/home/u" },
    {} as never,
    "/work",
  );
  expect(launched).toBe("/x/muse");
  expect(feeder.placeOf(launched!)).toBe("/x/muse/plugins/data/cc-candybar");
  expect(feeder.dataDirOfPlace("/x/muse/plugins/data/cc-candybar")).toBe(
    launched,
  );
  expect(MUSE_AGENT_DEF.dataDirOf({ HOME: "/home/u" }, {} as never, "/w")).toBe(
    "/home/u/.local/share/muse",
  );
  // A relative XDG_DATA_HOME is ignored, so no starter resolves it against
  // the directory it happens to run in.
  expect(
    MUSE_AGENT_DEF.dataDirOf(
      { XDG_DATA_HOME: "rel", HOME: "/home/u" },
      {} as never,
      "/w",
    ),
  ).toBe("/home/u/.local/share/muse");
});

test.each([
  ["another plugin's data", "/x/muse/plugins/data/other"],
  ["the plugin data root", "/x/muse/plugins/data"],
  ["a relative place", "x/muse/plugins/data/cc-candybar"],
  ["an empty place", ""],
])("names no data directory for %s", (_label, place) => {
  expect(feeder.dataDirOfPlace(place)).toBeNull();
});

test.each([
  [["muse", "--for", "7", "--place", "/x/muse/plugins/data/cc-candybar"], null],
  [["muse", "--for", "7"], "usage"],
  [
    [
      "muse",
      "--for",
      "7",
      "--for",
      "8",
      "--place",
      "/x/muse/plugins/data/cc-candybar",
    ],
    null,
  ],
  [
    ["muse", "--for", "seven", "--place", "/x/muse/plugins/data/cc-candybar"],
    "usage",
  ],
  [["muse", "--for", "7", "--place", "/x/muse/plugins/data/other"], "no place"],
  [
    ["muse", "--for", "7", "--place", "/p", "--data-dir", "/x"],
    "Unknown option",
  ],
  [
    [
      "muse",
      "extra",
      "--for",
      "7",
      "--place",
      "/x/muse/plugins/data/cc-candybar",
    ],
    "usage",
  ],
  [
    [
      "claude-code",
      "--for",
      "7",
      "--place",
      "/x/muse/plugins/data/cc-candybar",
    ],
    "no feeder",
  ],
])("feed's words %j", (args, problem) => {
  const words = feedWords(args);
  if (problem === null)
    expect(words).toMatchObject({
      pid: expect.any(Number),
      dataDir: "/x/muse",
    });
  else expect((words as { problem: string }).problem).toContain(problem);
});

// [LAW:behavior-not-structure] A refusal is left where the daemon the
// feeder delivers to reads it, whatever daemon runs now: read from the file a
// daemon would read and from the daemon each start told.
const refusalAt = (file: string): unknown =>
  JSON.parse(fs.readFileSync(file, "utf8"));

test("a refused start leaves its refusal for the daemon install's record names, and tells that daemon", async () => {
  const s = made();
  s.install();
  fs.mkdirSync(path.join(s.place.dir, "lease.json"));
  const outcome = await s.start();
  expect(outcome).toMatchObject({ kind: "refused" });
  expect(refusalAt(s.recordedRefusal)).toEqual({
    feeder: "muse-feed",
    place: s.place.dir,
    reason: (outcome as { reason: string }).reason,
  });
  expect(fs.existsSync(s.ownRefusal)).toBe(false);
  expect(s.told).toEqual([s.record]);
});

test("a place install never recorded leaves its refusal for the daemon the starter's own environment names", async () => {
  const s = made();
  const outcome = await s.start();
  expect(outcome).toMatchObject({ kind: "refused" });
  expect(refusalAt(s.ownRefusal)).toMatchObject({
    place: s.place.dir,
    reason: expect.stringContaining("install"),
  });
  expect(s.told).toEqual([s.world.host.env]);
});

// The record names another state directory than the starter's own, so the
// refusal left before install and the success after it land apart.
test("a start that succeeds once install records the place clears the refusal left before it", async () => {
  const s = made();
  await s.start();
  expect(fs.existsSync(s.ownRefusal)).toBe(true);
  s.install();
  expect(await s.start()).toEqual({ kind: "started" });
  expect(fs.existsSync(s.ownRefusal)).toBe(false);
  expect(fs.existsSync(s.recordedRefusal)).toBe(false);
});

test("a start that starts or finds a feeder clears its place's refusal, and tells the daemon", async () => {
  const s = made();
  s.install();
  const lease = path.join(s.place.dir, "lease.json");
  fs.mkdirSync(lease);
  await s.start();
  expect(fs.existsSync(s.recordedRefusal)).toBe(true);
  fs.rmdirSync(lease);
  expect(await s.start()).toEqual({ kind: "started" });
  expect(fs.existsSync(s.recordedRefusal)).toBe(false);
  // A start that finds its feeder holding clears a refusal too.
  fs.mkdirSync(lease);
  await s.start();
  fs.rmdirSync(lease);
  s.probe.start(FEEDER.pid, FEEDER.startTime);
  writeLease(s.place, "holding", FEEDER);
  expect(await s.start()).toEqual({ kind: "held", feeder: FEEDER });
  expect(fs.existsSync(s.recordedRefusal)).toBe(false);
  expect(s.told).toHaveLength(4);
});

test("a start no daemon hears keeps its outcome, and its place's log says so", async () => {
  const s = made();
  s.install();
  expect(await s.start()).toEqual({ kind: "started" });
  const unheard = "no daemon heard of this start";
  expect(fs.readFileSync(s.place.log, "utf8")).toContain(
    `${unheard}, so the next to serve reads it: nothing listens at the socket`,
  );
  s.daemon.answer = { kind: "told" };
  fs.rmSync(s.place.log);
  expect(await s.start()).toEqual({ kind: "started" });
  expect(fs.readFileSync(s.place.log, "utf8")).not.toContain(unheard);
});

test("a start whose refusal the disk refuses keeps its outcome, says why in its place's log, and still tells the daemon", async () => {
  const s = made();
  s.install();
  fs.mkdirSync(path.join(s.place.dir, "lease.json"));
  // Where the refusals go is a file, so nothing can be made in it.
  fs.mkdirSync(path.dirname(path.dirname(s.recordedRefusal)), {
    recursive: true,
  });
  fs.writeFileSync(path.dirname(s.recordedRefusal), "");
  expect(await s.start()).toMatchObject({ kind: "refused" });
  expect(fs.readFileSync(s.place.log, "utf8")).toContain(
    "this start's outcome was not left for the bars",
  );
  expect(s.told).toEqual([s.record]);
});

test("feed exits 0 once a feeder is started or holds, 1 when refused, 2 for its words", async () => {
  const s = made();
  const err = jest.spyOn(process.stderr, "write").mockReturnValue(true);
  try {
    const words = ["muse", "--for", String(MUSE_PID), "--place", s.place.dir];
    expect(await runFeed(["muse"], s.world)).toBe(2);
    expect(await runFeed(words, s.world)).toBe(1);
    s.install();
    expect(await runFeed(words, s.world)).toBe(0);
  } finally {
    err.mockRestore();
  }
});

// [LAW:carrying-cost] A hook starts on every prompt and every start is said,
// so the log keeps one generation past the daemon log's size.
test("the place's log becomes its one older generation past the daemon log's size", () => {
  const s = made();
  fs.mkdirSync(s.place.dir, { recursive: true });
  fs.writeFileSync(s.place.log, "");
  fs.truncateSync(s.place.log, MAX_BYTES + 1);
  appendFeederLog(s.place, 0, "info", "after");
  expect(fs.statSync(`${s.place.log}.1`).size).toBe(MAX_BYTES + 1);
  expect(fs.readFileSync(s.place.log, "utf8")).toBe(
    "1970-01-01T00:00:00.000Z [info] after\n",
  );
});

// Two writers at the size both rotate: the second finds the file gone, and
// its line still lands in the new live file.
test("a writer that loses the rotation to another still writes its line", () => {
  const s = made();
  fs.mkdirSync(s.place.dir, { recursive: true });
  fs.writeFileSync(s.place.log, "");
  fs.truncateSync(s.place.log, MAX_BYTES + 1);
  const rename = jest.spyOn(fs, "renameSync").mockImplementationOnce(() => {
    // The other writer rotated first.
    rename.mockRestore();
    fs.renameSync(s.place.log, `${s.place.log}.1`);
    throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
  });
  appendFeederLog(s.place, 0, "info", "after");
  expect(fs.readFileSync(s.place.log, "utf8")).toBe(
    "1970-01-01T00:00:00.000Z [info] after\n",
  );
  expect(fs.statSync(`${s.place.log}.1`).size).toBe(MAX_BYTES + 1);
});

// A start names the feeder's data directory (feederArgs); words it cannot
// read have no place to log to, so they are the process's to say.
test("a feeder reads its data directory, absolute, and says why it cannot", () => {
  expect(feederWords(["--data-dir", "/data/muse"])).toEqual({
    dataDir: "/data/muse",
  });
  expect(feederWords(["--data-dir", "data/muse"])).toHaveProperty("problem");
  expect(feederWords([])).toHaveProperty("problem");
  expect(feederWords(["--place", "/x"])).toHaveProperty("problem");
});

test("the hook install writes hands feed Muse's process and the place Muse gives the plugin", () => {
  const s = made();
  // A stand-in for the staged command that prints the words it is run with.
  const entry = path.join(s.root, "entry.sh");
  fs.writeFileSync(entry, '#!/bin/sh\nprintf "%s\\n" "$@"\n', { mode: 0o755 });
  const supportDir = path.join(s.root, "support");
  const install = museFeederInstall({
    host: { env: { HOME: s.root }, home: s.root, tmp: s.root },
  } as never);
  for (const { file, text } of install.files(entry, supportDir)) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }
  const hookDir = path.join(supportDir, "muse-plugin");
  // As Muse runs it: `sh hooks/feed.sh` in the plugin, given only its data
  // directory's variable.
  const printed = execFileSync("sh", ["hooks/feed.sh"], {
    cwd: hookDir,
    env: { PATH: "/usr/bin:/bin", MUSE_PLUGIN_DATA_DIR: s.place.dir },
    encoding: "utf8",
  })
    .trim()
    .split("\n");
  expect(printed).toEqual([
    "feed",
    "muse",
    "--for",
    String(process.pid),
    "--place",
    s.place.dir,
  ]);
  expect(feedWords(printed.slice(1))).toMatchObject({
    pid: process.pid,
    dataDir: s.dataDir,
  });
});

test("install's record keeps the machine's places and none of a session's facts", () => {
  expect(
    recordedEnvironment({
      HOME: "/home/u",
      XDG_STATE_HOME: "/s",
      XDG_CONFIG_HOME: "",
      CC_CANDYBAR_SOCKET: "/tmp/sock",
      CC_CANDYBAR_CONFIG: "/home/u/bar.json5",
      TERM: "xterm-kitty",
      TOKEN: "private",
    }),
  ).toEqual({
    HOME: "/home/u",
    XDG_STATE_HOME: "/s",
    CC_CANDYBAR_SOCKET: "/tmp/sock",
  });
});
