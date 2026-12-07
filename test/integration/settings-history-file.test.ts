import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SessionState } from "../../src/renderer/session-state";
import { SettingsHistory } from "../../src/renderer/settings-history";
import { HISTORY_FILE } from "../../src/daemon/history-file";
import { sessionFileAtOnce } from "../../src/daemon/session-state-file";
import { SessionDirs, type Publish } from "../../src/daemon/session-dirs";
import { publishByRename } from "../../src/utils/atomic-write";
import { diffChanges } from "../../src/config/config-changes";
import { sessionIdOf } from "../../src/daemon/foundations/session-id";

const SID = sessionIdOf("s1");
let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "cc-candybar-history-file-"));
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

// The history's storage over the session directories under `dir`, as a
// profile builds it.
const historyStorage = (publish?: Publish) =>
  sessionFileAtOnce(
    HISTORY_FILE.name,
    new SessionDirs(dir, { now: Date.now }).file(HISTORY_FILE, publish),
    () => {},
  );
// A session's history file, in its own directory.
const historyFileOf = (session: string): string =>
  path.join(dir, session, HISTORY_FILE.file);
const writtenByHand = (session: string, history: unknown): void => {
  fs.mkdirSync(path.join(dir, session));
  fs.writeFileSync(historyFileOf(session), JSON.stringify(history));
};

test("retired setting keys leave committed history, and every other change stays", () => {
  // brandon-rename-sweep-x4yf: steps recorded under `look` before it was
  // renamed `style`. Undoing one would restore a key nothing reads; every
  // other change, and every other session, stays undoable.
  const change = (key: string) => ({
    kind: "session",
    key,
    before: null,
    after: "vivid",
  });
  const file = {
    kind: "layer",
    role: "user",
    digest: "c",
    changes: diffChanges("{ a: 1 }", "{ a: 2 }"),
  };
  writtenByHand(SID, {
    past: [[change("look")], [change("style"), change("progression")], [file]],
    future: [[change("look")]],
  });
  writtenByHand("other", { past: [[file]], future: [] });
  const { sessions, found } = historyStorage().observe();
  expect(Object.fromEntries(sessions)).toEqual({
    [SID]: {
      past: [[change("style")], [file]],
      future: [],
    },
    other: { past: [[file]], future: [] },
  });
  const why = "its changes are to a key that is not a setting in this build";
  expect(found).toEqual({
    kind: "read",
    dropped: [
      { session: SID, part: "look", why },
      { session: SID, part: "progression", why },
    ],
  });
});

// Undo compares a step's setting texts as values, so one that does not
// decode is refused where the file is read, never thrown out of a click.
test("a history file holding a setting that is not JSON5 is refused, and says where", () => {
  const [change] = diffChanges("{ a: 1 }", "{ a: 2 }");
  writtenByHand(SID, {
    past: [
      [
        {
          kind: "layer",
          role: "user",
          digest: "c",
          changes: [{ ...change, read: { kind: "value", text: '"nord' } }],
        },
      ],
    ],
    future: [],
  });
  const { sessions, found } = historyStorage().observe();
  expect(sessions.size).toBe(0);
  expect(found).toEqual({
    kind: "read",
    dropped: [
      {
        session: SID,
        part: null,
        why: `history.json past[0][0].changes[0] holds a setting that is not JSON5: "\\"nord"`,
      },
    ],
  });
});

// [LAW:single-enforcer] A history handed in is held to the bound every step
// is, and what the bound dropped is told to the host to write.
test("a history handed in over the step bound keeps its newest steps, and the host is told", () => {
  const step = (n: number) => [
    { kind: "session" as const, key: "padding", before: null, after: `${n}` },
  ];
  const past = Array.from({ length: 60 }, (_, n) => step(n));
  const history = new SettingsHistory(new SessionState());
  history.take(SID, { past, future: [] });
  history.take(sessionIdOf("empty"), { past: [], future: [] });
  // A session handed with no history file holds none, and is told nothing.
  history.take(sessionIdOf("none"), null);
  expect(history.history(SID)).toEqual({ past: past.slice(-50), future: [] });
  expect(history.drain()).toEqual([
    {
      kind: "put",
      store: "settings-history",
      key: SID,
      value: { past: past.slice(-50), future: [] },
    },
    { kind: "put", store: "settings-history", key: "empty", value: null },
  ]);
});

// One build runs: a history this build has no shape for (a step that held
// the file's two texts, or a savepoint) is refused whole and named, never
// read in part.
test("a history file in a shape this build does not write is refused, and says where", () => {
  const texts = {
    kind: "layer",
    role: "user",
    digest: "c",
    before: "{ a: 1 }",
    after: "{ a: 2 }",
  };
  writtenByHand(SID, { past: [[texts]], future: [] });
  writtenByHand("other", { past: [], future: [], savepoint: { at: 0 } });
  const { sessions, found } = historyStorage().observe();
  expect(sessions.size).toBe(0);
  if (found.kind !== "read") throw new Error(`found ${found.kind}`);
  // In the order the directories list, which is the filesystem's.
  expect(
    [...found.dropped].sort((a, b) => a.session.localeCompare(b.session)),
  ).toEqual([
    {
      session: "other",
      part: null,
      why: "history.json savepoint: no such field",
    },
    {
      session: SID,
      part: null,
      why: "history.json past[0][0].before: no such field",
    },
  ]);
});

// [LAW:no-silent-failure] A write the disk refuses is told as every
// per-session file's is, stays pending, and is told again when one lands.
test("a history write the disk refuses is told, held for the next write, and told again when one lands", async () => {
  const refused = { value: true };
  const storage = historyStorage({
    behind: async () => {
      throw new Error("the history writes at once");
    },
    now: (at, body) => {
      if (refused.value) throw new Error("ENOSPC: no space left on device");
      publishByRename(at, body, 0o600);
    },
  });
  const told: Array<string | null> = [];
  storage.landed((landed) =>
    told.push(landed.ok ? null : landed.error.message),
  );
  storage.put(SID, { past: [], future: [] });
  expect(told).toHaveLength(1);
  expect(told[0]).toContain("ENOSPC");
  // What is pending is what the close's flush writes, and a flush that cannot
  // says so.
  await expect(storage.flush()).rejects.toThrow("ENOSPC");
  refused.value = false;
  await storage.flush();
  expect(told.at(-1)).toBeNull();
  expect(JSON.parse(fs.readFileSync(historyFileOf(SID), "utf8"))).toEqual({
    past: [],
    future: [],
  });
  // Nothing pending is nothing to write, and nothing to tell.
  await storage.flush();
  expect(told).toHaveLength(3);
});
