import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SessionState } from "../../src/renderer/session-state";
import { SettingsHistory } from "../../src/renderer/settings-history";
import { HISTORY_FILE } from "../../src/daemon/history-file";
import { sessionFileAtOnce } from "../../src/daemon/session-state-file";
import { SessionDirs, type Publish } from "../../src/daemon/session-dirs";
import { publishByRename } from "../../src/utils/atomic-write";
import { NO_LAYERS } from "../helpers/history-step";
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
    new SessionDirs(dir, { now: Date.now }).file(
      HISTORY_FILE,
      undefined,
      publish,
    ),
    () => {},
  );
// A session's history file, in its own directory.
const historyFileOf = (session: string): string =>
  path.join(dir, session, HISTORY_FILE.file);
const writtenByHand = (session: string, history: unknown): void => {
  fs.mkdirSync(path.join(dir, session));
  fs.writeFileSync(historyFileOf(session), JSON.stringify(history));
};

test("a lone step over the byte bound leaves no history behind, and the host is told it is gone", () => {
  const history = new SettingsHistory(new SessionState(), () => {});
  const big = history.begin(NO_LAYERS);
  big.sessionState.set(SID, "theme", "x".repeat(9 * 1024 * 1024));
  big.commit();
  expect(history.drain()).toEqual([
    { kind: "put", store: "settings-history", key: SID, value: null },
  ]);
});

test("retired setting keys and the obsolete savepoint leave committed history", () => {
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
    before: "a",
    after: "b",
  };
  writtenByHand(SID, {
    past: [[change("look")], [change("style"), change("progression")], [file]],
    future: [[change("look")]],
    savepoint: {
      at: 2,
      net: [change("look"), file],
      below: [[change("look")]],
    },
  });
  writtenByHand("other", { past: [[file]], future: [] });
  const { result } = historyStorage().observe();
  if (result.kind === "failed") throw new Error(result.reason);
  expect(Object.fromEntries(result.value.sessions)).toEqual({
    [SID]: {
      past: [[change("style")], [file]],
      future: [],
    },
    other: { past: [[file]], future: [] },
  });
  const why = "its changes are to a key that is not a setting in this build";
  expect(result.value.dropped).toEqual([
    { session: SID, part: "look", why },
    { session: SID, part: "progression", why },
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
  storage.save(new Map([[SID, { past: [], future: [] }]]));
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
