// [LAW:no-silent-failure] A shipped feeder's place whose latest start was
// refused draws no bar of its own, so every other bar says it: one already
// drawing and one first drawn after it, from a daemon that was running, one
// that started later, and one that restarted while it stood, until a start for
// that place succeeds. Each case leaves the outcome as a start does
// (src/daemon/feeder-refusals.ts), tells the daemon as a start does, and
// reads the bars a person would.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { render } from "../helpers/daemon-e2e";
import {
  replyOf,
  startDaemon,
  type InWorkerDaemon,
} from "../helpers/in-worker-daemon";
import {
  prepareIsolatedDaemonEnv,
  type TestDaemonEnv,
} from "../helpers/spawn-isolated-daemon";
import { indicatorOf, readDiagnostics } from "../helpers/diagnostics-viewer";
import { eventually } from "../helpers/test-end";
import { hostOf } from "../../scripts/lib/host";
import { systemTimekeeper } from "../../scripts/lib/system-clock";
import { exchangeOutcome } from "../../src/daemon/client-transport";
import { feederRefusalsDir } from "../../src/daemon/paths";
import { PROTOCOL_VERSION } from "../../src/daemon/foundations/protocol";
import {
  leaveRefusal,
  refusalFile,
  type FeederRefusal,
} from "../../src/daemon/feeder-refusals";

jest.setTimeout(60_000);

let isolated: TestDaemonEnv;
let daemon: InWorkerDaemon | undefined;
let project: string;
let refusals: string;
beforeEach(() => {
  isolated = prepareIsolatedDaemonEnv("cc-candybar-feeder-refusals");
  project = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "cc-candybar-feeder-refusals-")),
  );
  refusals = feederRefusalsDir(hostOf(isolated.env));
});
afterEach(async () => {
  await daemon?.stop();
  daemon = undefined;
  fs.rmSync(project, { recursive: true, force: true });
});

const PLACE = "/home/someone/.local/share/muse/plugins/data/cc-candybar";
const REFUSAL: FeederRefusal = {
  feeder: "muse-feed",
  place: PLACE,
  reason: `${PLACE}/install.json is missing`,
};

// The daemon's directory is the one a start names, as its record and its own
// environment agree.
const dirs = () => ({ daemon: refusals, starter: refusals });

const started = (): InWorkerDaemon => (daemon = startDaemon(isolated.env));

// What a start does once it has an outcome: leave it, then tell the daemon.
const startEnds = async (refusal: FeederRefusal | null): Promise<void> => {
  leaveRefusal(dirs(), PLACE, refusal);
  await replyOf(daemon!.daemon, { v: PROTOCOL_VERSION, kind: "feeder-start" });
};

const indicator = async (sid: string): Promise<string | null> =>
  indicatorOf(await render(daemon!, sid, project));

// Every message a session's viewer shows, each whole and without its wrapping.
const said = async (sid: string): Promise<string[]> => {
  const bar = await render(daemon!, sid, project);
  return (await readDiagnostics(daemon!, sid, project, bar)).map((p) =>
    p.text.replace(/\s/g, ""),
  );
};
const bare = (text: string) => text.replace(/\s/g, "");

test("a refusal stands on a bar already drawing and on one first drawn after it, until a start for its place succeeds", async () => {
  started();
  expect(await indicator("drawing")).toBeNull();

  await startEnds(REFUSAL);
  expect(await indicator("drawing")).toBe("⚠ 1");
  expect(await indicator("later")).toBe("⚠ 1");
  // The viewer names the place, the refusal in full, and how it clears.
  const [message] = await said("later");
  expect(message).toContain(bare(PLACE));
  expect(message).toContain(bare(REFUSAL.reason));
  expect(message).toContain(
    bare("clears when a start for that place next succeeds"),
  );
  expect(message).toContain(bare(refusalFile(refusals, PLACE)));

  await startEnds(null);
  expect(await indicator("drawing")).toBeNull();
  expect(await indicator("later")).toBeNull();
});

test("a refusal left while no daemon ran stands on the first bar of the daemon that starts after it", async () => {
  leaveRefusal(dirs(), PLACE, REFUSAL);
  started();
  expect(await indicator("first")).toBe("⚠ 1");
});

test("a refusal standing when its daemon restarts stands on the next daemon's bars", async () => {
  started();
  await startEnds(REFUSAL);
  expect(await indicator("before")).toBe("⚠ 1");
  await daemon!.stop();
  started();
  expect(await indicator("after")).toBe("⚠ 1");
});

test("a refusal file that cannot be read stands as its own message, naming the file", async () => {
  started();
  const file = refusalFile(refusals, PLACE);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, "{ not json");
  await startEnds(null);
  // A start's success removes its place's file whatever it held.
  expect(await indicator("drawing")).toBeNull();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, "{ not json");
  await replyOf(daemon!.daemon, { v: PROTOCOL_VERSION, kind: "feeder-start" });
  expect(await indicator("drawing")).toBe("⚠ 1");
  const [message] = await said("drawing");
  expect(message).toContain(
    bare(`A feeder's refusal at ${file} cannot be read`),
  );
});

// [LAW:behavior-not-structure] A start's telling as the client sends it, over
// a connection: the frame is admitted, answered as heard, and the bar moves.
test("a start's telling over a connection is heard, and the bars read the refusals again", async () => {
  started();
  leaveRefusal(dirs(), PLACE, REFUSAL);
  const heard = await exchangeOutcome(
    daemon!.connect(),
    systemTimekeeper,
    () => ({ kind: "feeder-start" }),
    { connectMs: 10_000, budgetMs: 10_000 },
    () => true,
  );
  expect(heard).toEqual({ kind: "ok", value: true });
  expect(await indicator("drawing")).toBe("⚠ 1");
});

// The viewer says the file's deletion clears the row, so it does with no
// start to tell the daemon: a place nobody starts again is cleared by hand.
test("a refusal file deleted by hand clears from every bar with no start telling the daemon", async () => {
  started();
  await startEnds(REFUSAL);
  expect(await indicator("drawing")).toBe("⚠ 1");
  fs.rmSync(refusalFile(refusals, PLACE));
  await eventually(
    async () => (await indicator("drawing")) === null,
    "the deleted refusal's row gone from the bar",
  );
  expect(await indicator("later")).toBeNull();
});
