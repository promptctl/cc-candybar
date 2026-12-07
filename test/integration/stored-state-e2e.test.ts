// [LAW:verifiable-goals] A per-session file the daemon cannot read is never
// lost and never silent: the bar the daemon draws names it and its bytes are
// kept beside it, and a root of session files that could not be listed is
// said on the bar as saving nothing.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { render } from "../helpers/daemon-e2e";
import { startDaemon, type InWorkerDaemon } from "../helpers/in-worker-daemon";
import { prepareIsolatedDaemonEnv } from "../helpers/spawn-isolated-daemon";
import type { TestDaemonEnv } from "../helpers/spawn-isolated-daemon";
import { indicatorOf, readDiagnostics } from "../helpers/diagnostics-viewer";
import { heldStorage } from "../helpers/held-storage";
import { sessionsDir } from "../../src/daemon/paths";
import { SessionDirs } from "../../src/daemon/session-dirs";
import { sessionIdOf } from "../../src/daemon/foundations/session-id";
import { SESSION_FILES } from "../../src/daemon/foundations/session-files";
import { hostOf } from "../../scripts/lib/host";
import type { SessionPicks } from "../../src/renderer-interface/stored-state";

jest.setTimeout(60_000);

let isolated: TestDaemonEnv;
let daemon: InWorkerDaemon | undefined;
let project: string;
beforeEach(() => {
  isolated = prepareIsolatedDaemonEnv("cc-candybar-stored-state");
  project = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "cc-candybar-stored-state-project-")),
  );
});
afterEach(async () => {
  await daemon?.stop();
  daemon = undefined;
  fs.rmSync(project, { recursive: true, force: true });
});

// What the bar's viewer says, each message whole.
const said = async (sid: string): Promise<string[]> => {
  const bar = await render(daemon!, sid, project);
  return (await readDiagnostics(daemon!, sid, project, bar)).map((p) => p.text);
};

test("a session's picks file that does not read is named on its bar, and its bytes are kept beside it", async () => {
  const dir = new SessionDirs(sessionsDir(hostOf(isolated.env)), {
    now: Date.now,
  }).dirOf(sessionIdOf("stored-unread"));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, SESSION_FILES.state), "{ not json");
  daemon = startDaemon(isolated.env);
  const pages = await said("stored-unread");
  expect(
    pages.find((p) => p.includes('in "stored-unread"'))?.replace(/\s+/g, " "),
  ).toContain(`a session (${SESSION_FILES.state} is not JSON`);
  // The store saves on: opening the viewer is a pick, so the session's file
  // is written, and that write first keeps the unread bytes aside.
  await daemon.stop();
  daemon = undefined;
  const written: unknown = JSON.parse(
    fs.readFileSync(path.join(dir, SESSION_FILES.state), "utf8"),
  );
  expect(written).toEqual(expect.any(Object));
  const [aside, ...more] = fs
    .readdirSync(dir)
    .filter((f) => f.startsWith(`${SESSION_FILES.state}.unread-`));
  expect(more).toEqual([]);
  expect(fs.readFileSync(path.join(dir, aside!), "utf8")).toBe("{ not json");
});

test("files that could not be listed stand on the bar as saving nothing", async () => {
  daemon = startDaemon(isolated.env, {
    profile: () => ({
      session: heldStorage<SessionPicks>(
        { kind: "refused", reason: "EIO: i/o error, scandir" },
        { file: "/state/sessions/*/state.json" },
      ).storage,
    }),
  });
  const pages = await said("stored-refused");
  expect(
    pages.find((p) => p.includes("EIO: i/o error, scandir"))?.replace(/\s+/g, " "),
  ).toContain("nothing is saved to it until the daemon starts again");
  // It stands: a later bar still says it.
  expect(
    (await said("stored-refused-later")).some((p) => p.includes("EIO")),
  ).toBe(true);
});

test("a file that is not there says nothing", async () => {
  daemon = startDaemon(isolated.env);
  const bar = await render(daemon, "stored-missing", project);
  // A bar with nothing to say has no indicator to open.
  const pages =
    indicatorOf(bar) === null
      ? []
      : await readDiagnostics(daemon, "stored-missing", project, bar);
  expect(pages.some((p) => p.text.includes("could not be read"))).toBe(false);
});
