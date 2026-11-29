// [LAW:no-silent-failure] A per-session file whose write fails is never silent:
// every bar says the file is behind what the daemon holds, in the same words
// whichever store it is and however its write was made, until a write lands.
// Each case makes a real storage's write fail and reads the viewer of a bar.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { click, linkTo, render } from "../../helpers/daemon-e2e";
import {
  startDaemon,
  type InWorkerDaemon,
} from "../../helpers/in-worker-daemon";
import { prepareIsolatedDaemonEnv } from "../../helpers/spawn-isolated-daemon";
import type { IsolatedDaemonEnv } from "../../../scripts/lib/daemon/isolated";
import { readDiagnostics } from "../../helpers/diagnostics-viewer";
import { systemTimekeeper } from "../../../scripts/lib/system-clock";
import { until } from "../../../scripts/lib/until";
import { SESSION_BOOK_FILE } from "../../../src/daemon/session-book";
import { SessionFile } from "../../../src/daemon/session-state-file";
import { daemonPaths } from "../../../src/daemon/paths";
import { hostOf } from "../../../scripts/lib/host";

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

let isolated: IsolatedDaemonEnv;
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
  isolated.removeTmpDirs();
  fs.rmSync(project, { recursive: true, force: true });
});

// What a refused disk says; each write of the book fails or lands as the case
// sets, at the step that writes the bytes. As a real refusal does, each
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
const refusing = (disk: Disk) => async (): Promise<void> => {
  if (disk.value) throw refusal(disk);
};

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
  test("stands behind on every bar, in the same words for the session state and the book, until a write lands", async () => {
    const state = daemonPaths(hostOf(isolated.env)).state;
    const sessionDir = path.join(state, "shared-session");
    const journal = path.join(sessionDir, "changes");
    const bookFile = path.join(state, "session-book.json");
    const bookRefused = { value: true, attempts: 0 };
    daemon = startDaemon(isolated.env, {
      sessionBook: (log) =>
        new SessionFile(
          SESSION_BOOK_FILE,
          bookFile,
          systemTimekeeper,
          0,
          log,
          refusing(bookRefused),
        ),
    });
    // The session state's own file refuses for real once the daemon has read
    // it: a journal it may not write.
    await render(daemon, "behind-a", project);
    fs.closeSync(fs.openSync(journal, "a"));
    fs.chmodSync(journal, 0o400);

    // A pick and a save each write the session state at once, in the click,
    // and every request writes the book.
    await clickOn("behind-a", "[pad+]");
    await clickOn("behind-a", "[keep]");

    // Every bar, not only the session that wrote.
    let rows: string[] = [];
    await until(
      async () => (rows = await behindOn("behind-b")).length === 2,
      () =>
        `two files behind on another session's bar, saw:\n${rows.join("\n")}`,
    );
    const rowOf = (store: string, file: string): string => {
      const [row, ...more] = rows.filter((r) => r.includes(bare(file)));
      expect(more).toEqual([]);
      expect(row).toContain(bare(store));
      return row!;
    };
    const session = rowOf("Sessionstate", sessionDir);
    const book = rowOf("Sessionbook", bookFile);
    expect(session).toContain("EACCES");
    expect(book).toContain(bare(DISK_FULL));
    // The session state's write is refused in the click, and is said once, as
    // the row and nothing beside.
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
      normalized(session, "Sessionstate", sessionDir),
    );

    // A write that lands clears its own file's row alone: the book, still
    // refused, stands.
    fs.chmodSync(journal, 0o600);
    await clickOn("behind-a", "[pad+]");
    await until(
      async () => {
        rows = await behindOn("behind-b");
        return rows.every((r) => !r.includes(bare(sessionDir)));
      },
      () =>
        `the session state row cleared once its write landed, saw ${rows.length}`,
    );
    expect(rows.some((r) => r.includes(bare(bookFile)))).toBe(true);

    // The book's row clears when its own write lands: a session it has not
    // held writes its content, where a hearing alone waits for the period.
    bookRefused.value = false;
    await render(daemon, "behind-c", project);
    await until(
      async () => {
        rows = await behindOn("behind-b");
        return rows.every((r) => !r.includes(bare(bookFile)));
      },
      () => `the book row cleared once its write landed, saw ${rows.length}`,
    );
  });
});
