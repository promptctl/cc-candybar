// [LAW:verifiable-goals] A session's settings are a file in its own
// directory, as the bar a daemon draws shows it: a setting written there by
// hand moves that session's bar and no other's, one picked on the bar is in
// the file and drawn by the next daemon, what the file holds that is not
// read is said on that bar, and the session a Claude Code process shows next
// starts from a copy.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { textOf, type Frame } from "../../src/render/frame";
import { effectsUrl, VERB_SET_STATE } from "../../src/click/wire";
import { sessionsDir } from "../../src/daemon/paths";
import { SESSION_FILES } from "../../src/daemon/foundations/session-files";
import { hostOf } from "../../scripts/lib/host";
import { click, drawnLink, render } from "../helpers/daemon-e2e";
import { readDiagnostics, indicatorOf } from "../helpers/diagnostics-viewer";
import { startDaemon, type InWorkerDaemon } from "../helpers/in-worker-daemon";
import { prepareIsolatedDaemonEnv } from "../helpers/spawn-isolated-daemon";
import { eventually } from "../helpers/test-end";
import { watchClock } from "../helpers/watch-clock";

jest.setTimeout(60_000);

const CONFIG = `{ segments: { mark: { template: 'a mark' } }, root: { h: ['mark'] } }`;

let env: NodeJS.ProcessEnv;
let project: string;
let daemon: InWorkerDaemon | undefined;
let sessions: string;
// When each Claude Code process started, as its record says.
const started = new Map<number, string>();
const poll = watchClock();

const start = (): InWorkerDaemon =>
  startDaemon(env, {
    watchClock: poll,
    claudeProcessStart: (_dir, pid) => started.get(pid) ?? null,
  });

beforeEach(() => {
  env = prepareIsolatedDaemonEnv("ccb-session-store").env;
  project = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "ccb-session-store-")),
  );
  fs.writeFileSync(path.join(project, "bar.json5"), CONFIG);
  sessions = sessionsDir(hostOf(env));
  started.clear();
  daemon = start();
});
afterEach(async () => {
  await daemon?.stop();
  daemon = undefined;
  fs.rmSync(project, { recursive: true, force: true });
});

const draw = (sid: string, pid?: number): Promise<Frame> =>
  render(daemon!, sid, project, pid === undefined ? {} : { parentPid: pid }, [
    "cc-candybar",
    "--config",
    path.join(project, "bar.json5"),
  ]);
const bar = async (sid: string, pid?: number): Promise<string> =>
  textOf(await draw(sid, pid));
const layerOf = (sid: string): string =>
  path.join(sessions, sid, SESSION_FILES.config);
const pick = (sid: string, setting: string, value: string) =>
  click(
    daemon!,
    drawnLink(
      daemon!,
      effectsUrl([{ verb: VERB_SET_STATE, args: [sid, setting, value] }]),
    ),
  );
// A session's bar once it draws as `accepts` says, the poll swept each try.
const barUntil = async (
  sid: string,
  accepts: (text: string) => boolean,
  what: string,
): Promise<string> => {
  let last = "";
  await eventually(
    async () => {
      poll.sweep();
      return accepts((last = await bar(sid)));
    },
    () => `${what}; the last bar was ${JSON.stringify(last)}`,
  );
  return last;
};
const write = (sid: string, text: string): void => {
  fs.mkdirSync(path.dirname(layerOf(sid)), { recursive: true });
  fs.writeFileSync(layerOf(sid), text);
};

test("a setting written into a session's config by hand moves that session's bar, and no other's", async () => {
  const [mine, other] = [await bar("hand-a"), await bar("hand-b")];
  expect(mine).toBe(other);
  write("hand-a", `{ globals: { padding: 4 } }\n`);
  const padded = await barUntil(
    "hand-a",
    (text) => text !== mine,
    "the bar of the session whose config was edited",
  );
  expect(padded).toContain("a mark");
  expect(padded.length).toBeGreaterThan(mine.length);
  expect(await bar("hand-b")).toBe(other);

  // The file removed, the setting is the config's again.
  fs.rmSync(layerOf("hand-a"));
  expect(
    await barUntil("hand-a", (text) => text === mine, "the bar as it was"),
  ).toBe(mine);
});

test("a setting picked on the bar is in the session's file, and the next daemon draws it", async () => {
  const plain = await bar("picked");
  await pick("picked", "padding", "4");
  const padded = await bar("picked");
  expect(padded).not.toBe(plain);
  expect(fs.readFileSync(layerOf("picked"), "utf8")).toBe(
    `{\n  globals: {\n    padding: 4,\n  },\n}\n`,
  );
  // A setting is the layer's alone: nothing else of the session holds it.
  expect(
    fs.existsSync(path.join(sessions, "picked", SESSION_FILES.state)),
  ).toBe(false);

  await daemon!.stop();
  daemon = start();
  expect(await bar("picked")).toBe(padded);
  expect(await bar("picked-not")).toBe(plain);
});

test("what a session's config holds that is not read is said on that session's bar, naming the file", async () => {
  await draw("broken");
  write("broken", `{ segments: {}, globals: { padding: 4, nothing: 1 } }\n`);
  await barUntil(
    "broken",
    (text) => text.includes("⚠"),
    "the bar of the session whose config holds what is not read",
  );
  const pages = (
    await readDiagnostics(daemon!, "broken", project, await draw("broken"))
  ).map((page) => page.text.replace(/\s+/g, ""));
  const named = `sessions/broken/${SESSION_FILES.config}`;
  expect(pages.filter((page) => page.includes(named))).toEqual([
    expect.stringContaining("`segments`isnotread"),
    expect.stringContaining("`globals.nothing`isnosettingasessioncanpick"),
  ]);
  // The setting beside them is still read, and another session says nothing.
  expect(indicatorOf(await draw("broken-not"))).toBeNull();
});

test("the session a Claude Code process shows next starts from a copy, and the two part from there", async () => {
  started.set(7, "Mon 09:00").set(8, "Mon 09:00");
  const plain = await bar("before-clear", 7);
  await pick("before-clear", "padding", "4");
  const padded = await bar("before-clear", 7);
  expect(padded).not.toBe(plain);

  // `/clear`: the same process, a session the host holds nothing of.
  expect(await bar("after-clear", 7)).toBe(padded);
  await eventually(
    () => fs.existsSync(layerOf("after-clear")),
    "the new session's own config layer",
  );
  // Another process's new session starts from nothing.
  expect(await bar("elsewhere", 8)).toBe(plain);

  await pick("after-clear", "padding", "0");
  await eventually(
    () => !fs.readFileSync(layerOf("after-clear"), "utf8").includes("4"),
    "the new session's change in its own file",
  );
  expect(fs.readFileSync(layerOf("before-clear"), "utf8")).toContain(
    "padding: 4",
  );
  expect(await bar("before-clear", 7)).toBe(padded);
});

test("a process id taken by a later process hands its session nothing", async () => {
  started.set(7, "Mon 09:00");
  const plain = await bar("first-life", 7);
  await pick("first-life", "padding", "4");
  started.set(7, "Tue 10:00");
  expect(await bar("second-life", 7)).toBe(plain);
});

test("a session that only draws keeps no settings and no state", async () => {
  await draw("drawn-only");
  await daemon!.stop();
  daemon = undefined;
  const kept = fs.existsSync(path.join(sessions, "drawn-only"))
    ? fs.readdirSync(path.join(sessions, "drawn-only"))
    : [];
  expect(kept.filter((file) => file !== SESSION_FILES.context)).toEqual([]);
});
