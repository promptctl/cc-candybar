// [LAW:verifiable-goals] A feeder's start (src/feeder/start.ts), as a launch
// and an agent's own hook both make it: it records its process, starts a
// feeder in install's recorded environment unless one holds the place, and
// refuses, in the place's own log too, what it cannot record. Whoever
// starts it, the feeder runs in the record's environment alone.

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
import { startFeeder } from "../../src/feeder/start";
import {
  feederPlace,
  readStarts,
  recordedEnvironment,
  writeLease,
  writeRecord,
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
  const probe = fakeProbe();
  probe.start(MUSE_PID, "muse");
  const install = (): void => {
    writeRecord(place, record);
    fs.mkdirSync(path.dirname(bundle), { recursive: true });
    fs.writeFileSync(bundle, "");
    const host = { env: record, home: root, tmp: root };
    fs.mkdirSync(path.dirname(hostBundlePath(host)), { recursive: true });
    fs.writeFileSync(hostBundlePath(host), hostBundleRecordText(bundle));
  };
  const start = () =>
    startFeeder(
      {
        host: { home: root, tmp: root },
        probe,
        launcher: fake.launcher,
        clock,
        node: "node",
      },
      feeder,
      MUSE_PID,
      dataDir,
    );
  return { root, dataDir, place, record, bundle, fake, probe, install, start };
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
});

test("refuses a place install never recorded, and says so in the place's log", async () => {
  const s = made();
  const outcome = await s.start();
  expect(outcome).toMatchObject({ kind: "refused" });
  expect((outcome as { reason: string }).reason).toContain(
    "cc-candybar install",
  );
  expect(fs.readFileSync(s.place.log, "utf8")).toContain(
    `start for ${MUSE_PID} refused`,
  );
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
  // hook strips its MUSE_PLUGIN_DATA_DIR, `<data dir>/plugins/data/<id>`
  // (checked live on Muse 1.5.1, under XDG_DATA_HOME=/x).
  const launched = MUSE_AGENT_DEF.dataDirOf(
    { XDG_DATA_HOME: "/x", HOME: "/home/u" },
    {} as never,
    "/work",
  );
  expect(launched).toBe("/x/muse");
  expect(feeder.placeOf(launched!)).toBe("/x/muse/plugins/data/cc-candybar");
  expect(MUSE_AGENT_DEF.dataDirOf({ HOME: "/home/u" }, {} as never, "/w")).toBe(
    "/home/u/.local/share/muse",
  );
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
