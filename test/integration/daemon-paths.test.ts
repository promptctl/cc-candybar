import { SESSION_FILES } from "../../src/daemon/foundations/session-files";
import { unscriptedLauncher } from "../helpers/scripted-launcher";
import fs from "node:fs";
import { hostOf } from "../../scripts/lib/host";

import os from "node:os";
import path from "node:path";

import { DaemonLog, logLines } from "../../src/daemon/log";
import { daemonPaths } from "../../src/daemon/paths";
import { productionAdapters } from "../../src/daemon/production-adapters";
import {
  DEFAULT_RENDERER_NAME,
  rendererNameOf,
} from "../../src/daemon/foundations/renderer-name";
import { sessionIdOf } from "../../src/daemon/foundations/session-id";
import { systemTimekeeper } from "../../scripts/lib/system-clock";
import { picksOf } from "../helpers/stored-state";

// [LAW:effects-at-boundaries] A daemon is aimed by the paths value it is built
// over (candybar-testing-ihvy.yfv), so one aimed at a temporary directory
// writes there and nowhere the environment names. The environment here names
// directories that stay empty, so a write that went to the environment's
// layout, and not the value's, is a file in one of them.
describe("a daemon aimed by its paths value", () => {
  let root: string;
  let ambient: string[];

  const tree = (dir: string): string[] =>
    fs.readdirSync(dir, { recursive: true, withFileTypes: false }).map(String);

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "ccb-paths-"));
    ambient = ["state", "cache", "registry", "sockets"].map((name) => {
      const dir = path.join(root, "ambient", name);
      fs.mkdirSync(dir, { recursive: true });
      return dir;
    });
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  // The environment's layout: nothing is handed a host over it, so a write
  // that reached its paths is a file in one of the ambient directories.
  const ambientEnv = (): NodeJS.ProcessEnv => ({
    XDG_STATE_HOME: ambient[0]!,
    XDG_CACHE_HOME: ambient[1]!,
    CC_CANDYBAR_DAEMON_REGISTRY_DIR: ambient[2]!,
    CC_CANDYBAR_SOCKET: path.join(ambient[3]!, "socket"),
  });

  const aimedEnv = (): NodeJS.ProcessEnv => ({
    XDG_STATE_HOME: path.join(root, "aimed", "state"),
    XDG_CACHE_HOME: path.join(root, "aimed", "cache"),
    CC_CANDYBAR_DAEMON_REGISTRY_DIR: path.join(root, "aimed", "registry"),
    CC_CANDYBAR_SOCKET: path.join(root, "aimed", "sockets", "socket"),
  });

  // A daemon aimed at its own socket places no link under a session's HOME:
  // the link is the live daemon's, and the plugin of a session aimed here
  // names this socket itself.
  test("every path of the value is under the directories its environment names", () => {
    const { linkedSocket, ...paths } = daemonPaths(hostOf(aimedEnv()));
    expect(linkedSocket).toBeNull();
    expect(
      Object.values(paths).filter(
        (p) => !p.startsWith(path.join(root, "aimed")),
      ),
    ).toEqual([]);
  });

  // [LAW:one-source-of-truth] A session's stores are its files in its one
  // directory, named by the store alone: whichever renderer draws the
  // session reads and writes these, so one bound removes the session whole.
  test("a session's stores are files in its one directory, named by store alone", async () => {
    const aimed = daemonPaths(hostOf(aimedEnv()));
    const daemonLog = new DaemonLog(aimed.log, systemTimekeeper);
    const adapters = productionAdapters(aimed, daemonLog, systemTimekeeper);
    const storage = adapters.sessionStorage(() => {});
    const s1 = sessionIdOf("s1");
    storage.session.put(s1, picksOf({ theme: "x" }));
    storage.history.put(s1, { past: [], future: [] });
    storage.navigation.put(s1, {
      visits: [{ from: [], to: [{ key: "menus.m", value: "open" }] }],
      cursor: 1,
    });
    await Promise.all([storage.session.flush(), storage.navigation.flush()]);
    storage.config.write(s1, "{ globals: {} }\n");

    expect(tree(aimed.state).filter((f) => f.startsWith("renderers"))).toEqual(
      [],
    );
    expect(tree(aimed.sessions).sort()).toEqual(
      [
        "s1",
        `s1/${SESSION_FILES.state}`,
        `s1/${SESSION_FILES.config}`,
        `s1/${SESSION_FILES.history}`,
        `s1/${SESSION_FILES.navigation}`,
      ].sort(),
    );
  });

  test("what its adapters write lands under the value, and the environment's directories stay empty", async () => {
    const aimed = daemonPaths(hostOf(aimedEnv()));
    // The fixture is sound: the ambient layout is the one the directories were made for.
    const { linkedSocket: _, ...ambientPaths } = daemonPaths(
      hostOf(ambientEnv()),
    );
    expect(
      Object.values(ambientPaths).filter(
        (p) => !p.startsWith(path.join(root, "ambient")),
      ),
    ).toEqual([]);
    const daemonLog = new DaemonLog(aimed.log, systemTimekeeper);
    try {
      const adapters = productionAdapters(aimed, daemonLog, systemTimekeeper);

      daemonLog.log("info", "a line");
      await daemonLog.drained();

      const retiredFile = path.join(aimed.state, "doctor-marks.json");
      const retiredContents = '{"already recorded":"drawn"}\n';
      fs.mkdirSync(aimed.state, { recursive: true });
      fs.writeFileSync(retiredFile, retiredContents);
      const storage = adapters.sessionStorage(() => {});
      storage.session.put(sessionIdOf("s1"), picksOf({ theme: "x" }));
      await storage.session.flush();
      adapters.linkKey();
      const limits = adapters.limits({
        startedAtMs: 0,
        exit: () => {},
        launcher: unscriptedLauncher(),
        log: () => {},
      });
      limits.writeMemoryReport(
        path.join(limits.snapshotDir, "report.txt"),
        "r",
      );
      limits.writeLogNow();

      expect(logLines(aimed.log).join("\n")).toContain("a line");
      expect(
        fs.existsSync(path.join(aimed.sessions, "s1", SESSION_FILES.state)),
      ).toBe(true);
      expect(fs.readFileSync(retiredFile, "utf8")).toBe(retiredContents);
      expect(fs.existsSync(path.join(aimed.state, "link.key"))).toBe(true);
      expect(fs.existsSync(path.join(aimed.state, "report.txt"))).toBe(true);
      expect(ambient.flatMap(tree)).toEqual([]);
    } finally {
      daemonLog.dispose();
    }
  });
});
