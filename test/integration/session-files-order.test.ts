// [LAW:behavior-not-structure] Each per-session store, saved through its own
// file and read back by a fresh store, keeps what the root of session
// directories keeps: past the root's bound the session made longest ago goes,
// from the session book and the session state alike. The settings history
// bounds each session's own steps and drops no session.
// Ids that look numeric keep their place among UUIDs; an array index, which a
// record would list first, never enters (test/unit/session-id.test.ts), and a
// session directory named by one is dropped by name.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  sessionIdOf,
  type SessionId,
} from "../../src/daemon/foundations/session-id";
import { PROTOCOL_VERSION } from "../../src/daemon/foundations/protocol";
import { checkRenderRequest } from "../../src/daemon/render-checkpoint";
import { SESSION_BOOK_FILE, SessionBook } from "../../src/daemon/session-book";
import {
  SESSION_STATE_FILE,
  SessionFile,
  sessionFileAtOnce,
  type SessionFileKind,
} from "../../src/daemon/session-state-file";
import { HISTORY_FILE } from "../../src/daemon/history-file";
import { SessionDirs } from "../../src/daemon/session-dirs";
import {
  RendererStores,
  SessionStores,
  ephemeralSessionStorage,
  type SessionStorage,
} from "../../src/daemon/session-stores";
import { DEFAULT_RENDERER_NAME } from "../../src/daemon/foundations/renderer-name";
import {
  reportText,
  type StoreReport,
} from "../../src/daemon/foundations/stored-file";
import { SessionState } from "../../src/renderer/session-state";
import { SettingsHistory } from "../../src/renderer/settings-history";
import { systemTimekeeper } from "../../scripts/lib/system-clock";
import { NO_LAYERS } from "../helpers/history-step";
import { TEST_ENV } from "../helpers/session-environment";
import { environmentKey } from "../../src/daemon/foundations/session-env";
import { NOT_HEARD } from "../helpers/held-storage";
import { nothingHeard } from "../helpers/session-environment";

// The sessions in the order they are written, oldest first: number-like ids
// that are no array index among UUIDs, then as many more as a bound needs.
const WRITTEN = [
  "07",
  "6a1f9a52-3c1e-4d7b-9e0a-2f4b8c6d1e01",
  "1e3",
  "6a1f9a52-3c1e-4d7b-9e0a-2f4b8c6d1e02",
  "4294967295",
  "6a1f9a52-3c1e-4d7b-9e0a-2f4b8c6d1e03",
];
const idsOf = (count: number): SessionId[] =>
  [
    ...WRITTEN,
    ...Array.from({ length: count - WRITTEN.length }, (_, i) => `session-${i}`),
  ].map(sessionIdOf);
// The session written after the file is read back.
const NEWEST = sessionIdOf("6a1f9a52-3c1e-4d7b-9e0a-2f4b8c6d1eff");

// The root of the session directories.
let dir: string;
const log = (): void => {};
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "cc-session-files-order-"));
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

// One store's file across the session directories, as a daemon reads it.
const diskOf = <V>(kind: SessionFileKind<V>, bound?: number) =>
  new SessionDirs(dir, systemTimekeeper, log, bound).file(kind);
// Where the bar says a store's files are.
const filesOf = (kind: { readonly file: string }): string =>
  path.join(dir, "*", kind.file);

// [LAW:behavior-not-structure] A directory no save can make, so these files
// alone are written by hand: each session's value in its own directory.
const writtenByHand = (
  kind: { readonly file: string },
  record: Readonly<Record<string, unknown>>,
): void => {
  for (const [session, value] of Object.entries(record)) {
    fs.mkdirSync(path.join(dir, session));
    fs.writeFileSync(path.join(dir, session, kind.file), JSON.stringify(value));
  }
};

// What the bar says of the load of a store's files.
const saidOf = (
  loads: readonly StoreReport[],
  kind: { readonly file: string },
): string[] =>
  loads.flatMap((report) =>
    report.file === filesOf(kind) ? [reportText(report) ?? ""] : [],
  );

const droppedKey = (
  loads: readonly StoreReport[],
  store: string,
  kind: { readonly file: string },
  key: string,
) =>
  expect(saidOf(loads, kind)).toEqual([
    `${store} (${filesOf(kind)}): the load dropped what it could not read: a session (session id is ${JSON.stringify(key)}, an array index, which is never a session id) in ${JSON.stringify(key)}`,
  ]);

// The host's stores over the file, and every session in `serves` handed to
// a renderer as the first input naming it would hand it: what each hand-off
// read, and what the bar is told of them.
const handedOver = (
  storage: Partial<SessionStorage>,
  serves: readonly SessionId[],
) => {
  const loads: StoreReport[] = [];
  const hearing = {
    ...NOT_HEARD,
    reported: (reports: readonly StoreReport[]) => loads.push(...reports),
  };
  const files = new SessionStores({ ...ephemeralSessionStorage(), ...storage }, hearing, () => DEFAULT_RENDERER_NAME);
  const stores = new RendererStores(DEFAULT_RENDERER_NAME, files, hearing);
  const handed = serves.map((session) => stores.moved({ kind: "names", session }).handed[0]!);
  // The daemon's close: the renderer's stores, then the files.
  const close = async (): Promise<void> => {
    stores.close();
    await files.close();
  };
  return { stores, handed, loads, close };
};

describe("the session book's file", () => {
  // `book` hears a statusline request of `session`, across the host's
  // checkpoint, with the environment it registered.
  const hear = (book: SessionBook, session: SessionId): void => {
    const checked = checkRenderRequest(
      {
        v: PROTOCOL_VERSION,
        kind: "render",
        hookData: {
          hook_event_name: "Status",
          session_id: session,
          transcript_path: "/p/transcript.jsonl",
          cwd: "/p",
          model: { id: "claude-opus-4-7", display_name: "Opus 4.7" },
          workspace: { current_dir: "/p", project_dir: "/p", added_dirs: [] },
        },
        args: ["cc-candybar"],
        cwd: "/p",
        env: TEST_ENV,
        envKey: environmentKey(TEST_ENV),
      },
      { firstSightOfUnknownHookField: () => false },
      () => {},
      nothingHeard("/nowhere/home"),
    );
    if (!checked.ok) throw new Error(checked.problems.join("; "));
    book.heard(checked.req, checked.registration);
  };
  const bookOver = () => {
    const book = new SessionBook(
      new SessionFile(
        SESSION_BOOK_FILE.name,
        diskOf(SESSION_BOOK_FILE),
        systemTimekeeper,
        0,
        log,
      ),
      () => {},
    );
    return { book, loads: [book.load()] };
  };
  const known = (book: SessionBook, id: SessionId): boolean =>
    book.contextOf(id, null) !== null;

  test("read back full, the root drops the session made longest ago, and the book forgets it", async () => {
    // The root holds 256 sessions.
    const ids = idsOf(256);
    const { book: first } = bookOver();
    for (const id of ids) hear(first, id);
    await first.close();

    const { book: second } = bookOver();
    hear(second, NEWEST);
    // The bound is held as the write lands.
    await second.close();
    expect(known(second, ids[0]!)).toBe(false);
    for (const id of ids.slice(1)) expect(known(second, id)).toBe(true);
  });

  test("a key that is an array index is dropped by name", async () => {
    writtenByHand(SESSION_BOOK_FILE, {
      a: SESSION_BOOK_FILE.record({
        origin: { projectDir: "/a", cwd: "/a", target: { source: "search" } },
      }),
      "7": SESSION_BOOK_FILE.record({
        origin: { projectDir: "/7", cwd: "/7", target: { source: "search" } },
      }),
    });
    const { book, loads } = bookOver();
    expect(known(book, sessionIdOf("a"))).toBe(true);
    droppedKey(loads, "Session book", SESSION_BOOK_FILE, "7");
    await book.close();
  });
});

describe("the session state's file", () => {
  const PICK = "t";
  // A daemon over the file whose root holds `bound` sessions, its renderer
  // handed `serves`, each write taken as a turn's are.
  const daemonOver = (bound: number, serves: readonly SessionId[]) => {
    const { stores, handed, close } = handedOver(
      {
        session: new SessionFile(
          SESSION_STATE_FILE.name,
          diskOf(SESSION_STATE_FILE, bound),
          systemTimekeeper,
          0,
          log,
        ),
      },
      serves,
    );
    const state = new SessionState();
    for (const { session, stored } of handed)
      state.take(session, stored.picks, stored.config);
    // A pick that is no setting's, so the picks' file is what keeps it.
    const write = (id: SessionId, pick: string): void => {
      state.set(id, PICK, pick);
      stores.take(state.drain());
    };
    return { state, write, stores, close };
  };

  test("read back full, the root drops the session made longest ago", async () => {
    const ids = idsOf(6);
    const first = daemonOver(6, ids);
    ids.forEach((id, i) => first.write(id, `t${i}`));
    await first.close();

    const second = daemonOver(6, [NEWEST]);
    second.write(NEWEST, "new");
    await second.close();
    const third = daemonOver(6, [...ids, NEWEST]);
    expect(third.state.get(ids[0]!, PICK)).toBeNull();
    ids
      .slice(1)
      .forEach((id, i) => expect(third.state.get(id, PICK)).toBe(`t${i + 1}`));
    expect(third.state.get(NEWEST, PICK)).toBe("new");
    await third.close();
  });
});

describe("the settings history's file", () => {
  // A daemon over the file: a renderer's history handed `serves`, each pick
  // taken as a turn's are.
  const daemonOver = (serves: readonly SessionId[]) => {
    const { stores, handed, loads, close } = handedOver(
      {
        history: sessionFileAtOnce(
          HISTORY_FILE.name,
          diskOf(HISTORY_FILE),
          log,
        ),
      },
      serves,
    );
    const state = new SessionState();
    const history = new SettingsHistory(state);
    for (const { session, stored } of handed) {
      state.take(session, stored.picks, stored.config);
      history.take(session, stored.history);
    }
    const pick = (id: SessionId, theme: string): void => {
      const journal = history.begin(NO_LAYERS);
      journal.sessionState.set(id, "theme", theme);
      journal.commit();
      stores.take(history.drain());
    };
    return { history, pick, stores, loads, close };
  };

  // [LAW:one-source-of-truth] Which sessions there are is the root's to
  // decide: the history drops none for being many.
  test("read back, the history keeps every session's steps however many there are", async () => {
    const ids = idsOf(64);
    const first = daemonOver(ids);
    ids.forEach((id, i) => first.pick(id, `t${i}`));
    await first.close();

    const second = daemonOver([...ids, NEWEST]);
    second.pick(NEWEST, "new");
    for (const id of ids) expect(second.history.depth(id).undo).toBe(1);
    await second.close();
  });

  // [LAW:behavior-not-structure] No save writes a retired key, so these
  // files are written by hand, as an older build left them.
  test("a history holding only retired changes is not held", () => {
    const change = (key: string) => ({
      kind: "session",
      key,
      before: null,
      after: "x",
    });
    const real = sessionIdOf("6a1f9a52-3c1e-4d7b-9e0a-2f4b8c6d1e00");
    const retired = sessionIdOf("retired");
    writtenByHand(HISTORY_FILE, {
      [real]: { past: [[change("theme")]], future: [] },
      [retired]: { past: [[change("look")]], future: [] },
    });
    const { history, loads } = daemonOver([real, retired]);
    expect(history.depth(real).undo).toBe(1);
    expect(history.depth(retired).undo).toBe(0);
    expect(saidOf(loads, HISTORY_FILE)).toEqual([
      `Settings history (${filesOf(HISTORY_FILE)}): the load dropped what it could not read: a session (${HISTORY_FILE.file} holds only changes to "look", not a setting in this build) in "retired"`,
    ]);
  });
});
