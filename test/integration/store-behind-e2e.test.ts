// [LAW:no-silent-failure] A per-session file whose write fails is never silent:
// every bar says the file is behind what the daemon holds, in the same words
// whichever store it is and however its write was made, until a write lands.
// Each case makes a real storage's write fail and reads the viewer of a bar.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { click, linkTo, render } from "../helpers/daemon-e2e";
import { startDaemon, type InWorkerDaemon } from "../helpers/in-worker-daemon";
import { prepareIsolatedDaemonEnv } from "../helpers/spawn-isolated-daemon";
import type { TestDaemonEnv } from "../helpers/spawn-isolated-daemon";
import { readDiagnostics } from "../helpers/diagnostics-viewer";
import { systemTimekeeper } from "../../scripts/lib/system-clock";
import { eventually } from "../helpers/test-end";
import { HISTORY_FILE } from "../../src/daemon/history-file";
import {
  publishByRename,
  publishByRenameAsync,
} from "../../src/utils/atomic-write";
import { SESSION_BOOK_FILE } from "../../src/daemon/session-book";
import {
  SESSION_STATE_FILE,
  SessionFile,
  sessionFileAtOnce,
} from "../../src/daemon/session-state-file";
import { SessionDirs, type Publish } from "../../src/daemon/session-dirs";
import { sessionsDir } from "../../src/daemon/paths";
import { hostOf } from "../../scripts/lib/host";

jest.setTimeout(60_000);

const CONFIG = {
  globals: { padding: 1 },
  actions: {
    padUp: { set: "padding", min: 0, max: 16, by: 1 },
    keep: { save: true },
  },
  segments: {
    shown: { template: "PAD={{ .padding.effective }}" },
    ctl: {
      template: '{{ action "padUp" "[pad+]" }} {{ action "keep" "[keep]" }}',
    },
  },
  root: { h: ["shown", "ctl"] },
};

let isolated: TestDaemonEnv;
let daemon: InWorkerDaemon | undefined;
let project: string;
beforeEach(() => {
  isolated = prepareIsolatedDaemonEnv("cc-candybar-store-behind");
  project = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "cc-candybar-store-behind-project-")),
  );
  const config = path.join(
    isolated.env.XDG_CONFIG_HOME!,
    "cc-candybar",
    "config.json5",
  );
  fs.mkdirSync(path.dirname(config), { recursive: true });
  fs.writeFileSync(config, JSON.stringify(CONFIG));
});
afterEach(async () => {
  await daemon?.stop();
  daemon = undefined;
  fs.rmSync(project, { recursive: true, force: true });
});

// What a refused disk says; each write of a test's own fails or lands as the
// case sets, at the step that writes the bytes. As a real refusal does, each
// attempt's message names a staged file of its own.
const DISK_FULL = "ENOSPC: no space left on device";
interface Disk {
  value: boolean;
  attempts: number;
}
const refusal = (disk: Disk): Error => {
  disk.attempts += 1;
  return Object.assign(
    new Error(DISK_FULL + ", open 'file." + disk.attempts + ".tmp'"),
    { code: "ENOSPC" },
  );
};
const refusing = (disk: Disk): Publish => ({
  behind: async (file, body) => {
    if (disk.value) throw refusal(disk);
    await publishByRenameAsync(file, body, 0o600);
  },
  now: (file, body) => {
    if (disk.value) throw refusal(disk);
    publishByRename(file, body, 0o600);
  },
});

// The messages a bar's viewer shows, each whole and without its wrapping.
const said = async (sid: string): Promise<string[]> => {
  const bar = await render(daemon!, sid, project);
  return (await readDiagnostics(daemon!, sid, project, bar)).map((p) =>
    p.text.replace(/\s/g, ""),
  );
};
const BEHIND = "isbehindwhatthisdaemonholds";
const behindOn = async (sid: string): Promise<string[]> =>
  (await said(sid)).filter((m) => m.includes(BEHIND));

const clickOn = async (sid: string, text: string): Promise<void> =>
  click(daemon!, linkTo(await render(daemon!, sid, project), text));

const bare = (text: string) => text.replace(/\s/g, "");

describe("a per-session file whose write fails", () => {
  test("stands behind on every bar, in the same words for the picks, the book and the history, until a write lands", async () => {
    // Each store's file in every session's directory, as the bar names it.
    const root = sessionsDir(hostOf(isolated.env));
    const dirs = new SessionDirs(root, systemTimekeeper);
    const picksFile = path.join(root, "*", SESSION_STATE_FILE.file);
    const bookFile = path.join(root, "*", SESSION_BOOK_FILE.file);
    const historyFile = path.join(root, "*", HISTORY_FILE.file);
    // Each file its own disk, so a landing of one says nothing of another.
    const refused = { value: true, attempts: 0 };
    const bookRefused = { value: true, attempts: 0 };
    const historyRefused = { value: true, attempts: 0 };
    daemon = startDaemon(isolated.env, {
      profile: (log) => ({
        session: new SessionFile(
          SESSION_STATE_FILE.name,
          dirs.file(SESSION_STATE_FILE, undefined, refusing(refused)),
          systemTimekeeper,
          0,
          log,
        ),
        history: sessionFileAtOnce(
          HISTORY_FILE.name,
          dirs.file(HISTORY_FILE, undefined, refusing(historyRefused)),
          log,
        ),
      }),
      sessionBook: (log) =>
        new SessionFile(
          SESSION_BOOK_FILE.name,
          dirs.file(SESSION_BOOK_FILE, undefined, refusing(bookRefused)),
          systemTimekeeper,
          0,
          log,
        ),
    });

    // A pick writes the picks, a save writes the history, and every request
    // writes the book.
    await clickOn("behind-a", "[pad+]");
    await clickOn("behind-a", "[keep]");

    // Every bar, not only the session that wrote.
    let rows: string[] = [];
    await eventually(
      async () => (rows = await behindOn("behind-b")).length === 3,
      () =>
        `three files behind on another session's bar, saw:\n${rows.join("\n")}`,
    );
    const rowOf = (store: string, file: string): string => {
      const [row, ...more] = rows.filter((r) => r.includes(bare(file)));
      expect(more).toEqual([]);
      expect(row).toContain(bare(store));
      return row!;
    };
    const picks = rowOf("Sessionpicks", picksFile);
    const book = rowOf("Sessionbook", bookFile);
    const history = rowOf("Settingshistory", historyFile);
    expect(picks).toContain(bare(DISK_FULL));
    expect(book).toContain(bare(DISK_FULL));
    // The history's write is refused at once, not behind, and is said once, as
    // the row and nothing beside.
    expect(history).toContain(bare(DISK_FULL));
    expect(
      (await said("behind-b")).filter((m) => m.includes("couldnotbetaken")),
    ).toEqual([]);

    // The same words whichever store and whichever write: what differs is
    // the store, the file and the reason.
    const normalized = (row: string, store: string, file: string) =>
      row
        .replace(bare(store), "STORE")
        .replace(bare(file), "FILE")
        .replace(/—.*$/, "");
    expect(normalized(book, "Sessionbook", bookFile)).toBe(
      normalized(picks, "Sessionpicks", picksFile),
    );
    expect(normalized(history, "Settingshistory", historyFile)).toBe(
      normalized(picks, "Sessionpicks", picksFile),
    );

    // A write that lands clears its own file's row alone: the book and the
    // history, still refused, stand.
    refused.value = false;
    await clickOn("behind-a", "[pad+]");
    await eventually(
      async () => {
        rows = await behindOn("behind-b");
        return rows.every((r) => !r.includes(bare(picksFile)));
      },
      () => `the picks row cleared once its write landed, saw ${rows.length}`,
    );
    expect(rows.some((r) => r.includes(bare(bookFile)))).toBe(true);
    expect(rows.some((r) => r.includes(bare(historyFile)))).toBe(true);

    // The history's row clears when its own write lands.
    historyRefused.value = false;
    await clickOn("behind-a", "[keep]");
    await eventually(
      async () => {
        rows = await behindOn("behind-b");
        return rows.every((r) => !r.includes(bare(historyFile)));
      },
      () => `the history row cleared once its write landed, saw ${rows.length}`,
    );
  });
});
