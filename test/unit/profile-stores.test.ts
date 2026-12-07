// The host's stores of one renderer: a session is read from its files as it
// is handed, its writes are taken only while the renderer holds it, and a
// write a file refuses is told by its storage and still answers the next read.

import {
  ProfileStores,
  ephemeralProfile,
  type ProfileStorage,
  type StoreHearing,
} from "../../src/daemon/profile-stores";
import { commandTray } from "../../src/config/command-tray";
import { SETTINGS_ANCHOR, SETTINGS_OPEN } from "../../src/config/door";
import { EDIT_MODE_KEY } from "../../src/config/reserved-names";
import { EDIT_MODE_ARRANGE } from "../../src/config/loader/edit-mode";
import { SessionState } from "../../src/renderer/session-state";
import {
  sessionIdOf,
  type SessionId,
} from "../../src/daemon/foundations/session-id";
import { heldStorage, NOT_HEARD } from "../helpers/held-storage";
import type {
  StoreReport,
  StoreStanding,
} from "../../src/daemon/foundations/stored-file";
import type { SessionHistory } from "../../src/renderer-interface/history-storage";
import { picksOf } from "../helpers/stored-state";
import type {
  SessionPicks,
  StoreWrite,
} from "../../src/renderer-interface/stored-state";
import { ephemeralSessionConfigs } from "../../src/daemon/session-configs";

const S1 = sessionIdOf("s1");
const S2 = sessionIdOf("s2");
const STEP: SessionHistory = { past: [], future: [] };
const NORD = `{ globals: { palette: "nord" } }\n`;

const pickOf = (key: SessionId, pick: string): StoreWrite => ({
  kind: "put",
  store: "session-state",
  key,
  value: picksOf({ pick }),
});
const stepOf = (key: SessionId): StoreWrite => ({
  kind: "put",
  store: "settings-history",
  key,
  value: STEP,
});

function stores(
  storage: Partial<ProfileStorage> = {},
  hearing: Partial<StoreHearing> = {},
): ProfileStores {
  return new ProfileStores(
    { ...ephemeralProfile(), ...storage },
    { ...NOT_HEARD, ...hearing },
  );
}

test("a session is handed once, read from its files, and again only once it is let go of", () => {
  const session = heldStorage<SessionPicks>({
    kind: "ok",
    sessions: new Map([[S1, picksOf({ pick: "a" })]]),
  });
  const handed: SessionId[] = [];
  const profile = stores(
    { session: session.storage },
    { handed: (s) => handed.push(s) },
  );
  expect(profile.handOff(S1)).toEqual({
    session: S1,
    stored: { picks: picksOf({ pick: "a" }), config: null, history: null },
  });
  expect(profile.handOff(S1)).toBeNull();
  expect(profile.holds(S1)).toBe(true);
  profile.released(S1);
  expect(profile.holds(S1)).toBe(false);
  expect(profile.handOff(S1)?.stored.picks).toEqual(picksOf({ pick: "a" }));
  // Every hand-off is one the collector's sweep will let go of.
  expect(handed).toEqual([S1, S1]);
});

test("a renderer built again restores a committed menu and confirmation without restoring edit-mode keys", () => {
  const profile = stores();
  const first = new SessionState();
  const { stored } = profile.handOff(S1)!;
  first.take(S1, stored.picks, stored.config);
  first.set(S1, SETTINGS_ANCHOR, SETTINGS_OPEN);
  const arm = commandTray("commands.").actions["commands.clear.arm"]!;
  if (!("set" in arm && "to" in arm)) throw new Error("Expected a set action");
  first.set(S1, arm.set, arm.to);
  first.set(S1, EDIT_MODE_KEY, EDIT_MODE_ARRANGE);
  profile.take(first.drain());

  const [again] = profile.started([S1]);
  const replacement = new SessionState();
  replacement.take(S1, again!.stored.picks, again!.stored.config);
  expect(replacement.get(S1, SETTINGS_ANCHOR)).toBe(SETTINGS_OPEN);
  expect(replacement.get(S1, arm.set)).toBe(arm.to);
  expect(replacement.get(S1, EDIT_MODE_KEY)).toBeNull();
});

// [LAW:no-ambient-temporal-coupling] A start hands every session it opens and
// lets go of every other: a session the renderer held before its restart is
// handed again by the next input that names it.
test("a start hands the sessions it opens, and holds no other", () => {
  const profile = stores();
  profile.handOff(S1);
  expect(profile.started([S2]).map(({ session }) => session)).toEqual([S2]);
  expect(profile.holds(S1)).toBe(false);
  expect(profile.holds(S2)).toBe(true);
});

test("what a hand-off's read could not use reaches the bar, and a clean read says nothing", () => {
  const reported: StoreReport[] = [];
  const session = heldStorage<SessionPicks>(
    {
      kind: "ok",
      sessions: new Map(),
      dropped: [{ session: S1, part: null, why: "state.json is not JSON" }],
    },
    { file: "/state/sessions/*/state.json" },
  );
  const profile = stores(
    { session: session.storage },
    { reported: (reports) => reported.push(...reports) },
  );
  profile.handOff(S2);
  expect(reported).toEqual([]);
  expect(profile.handOff(S1)?.stored.picks).toBeNull();
  expect(reported).toEqual([
    {
      store: "Session picks",
      file: "/state/sessions/*/state.json",
      found: {
        kind: "read",
        sessions: 0,
        dropped: [{ session: S1, part: null, why: "state.json is not JSON" }],
      },
    },
  ]);
});

// [LAW:no-silent-failure] A file that refuses a write is told by its storage,
// not thrown into the turn that made it, and the write still answers the
// session's next read.
test("a history its file refuses is told, and the step is still what a hand-off reads", () => {
  const told: StoreStanding[] = [];
  const error = new Error("ENOSPC");
  const history = heldStorage<SessionHistory>(undefined, {
    file: "/state/history.json",
    put: () => history.land({ ok: false, error }),
  });
  const profile = stores(
    { history: history.storage },
    { told: (standing) => told.push(standing) },
  );
  profile.handOff(S1);
  profile.take([stepOf(S1), pickOf(S1, "a")]);
  expect(told).toEqual([
    { store: "Settings history", file: "/state/history.json", behind: error },
  ]);
  profile.released(S1);
  expect(profile.handOff(S1)?.stored).toEqual({
    picks: picksOf({ pick: "a" }),
    config: null,
    history: STEP,
  });
});

// [LAW:single-enforcer] Each write its own error boundary: one whose taking
// throws costs the others none of their share, and the turn still says it
// threw.
test("a write whose taking throws leaves the other writes their share", () => {
  const history = heldStorage<SessionHistory>();
  const profile = stores({
    session: heldStorage<SessionPicks>(undefined, {
      put: () => {
        throw new Error("a put that throws");
      },
    }).storage,
    history: history.storage,
  });
  profile.handOff(S1);
  expect(() => profile.take([pickOf(S1, "a"), stepOf(S1)])).toThrow(
    "a put that throws",
  );
  expect(history.puts).toEqual([{ session: S1, value: STEP }]);
});

// [LAW:no-silent-failure] A shutdown that lost state says so.
test("a close whose flush the file refuses rejects with the file's error", async () => {
  const refused = Object.assign(new Error("ENOSPC: no space"), {
    code: "ENOSPC",
  });
  const profile = stores({
    session: heldStorage<SessionPicks>(undefined, {
      flush: () => Promise.reject(refused),
    }).storage,
  });
  await expect(profile.close()).rejects.toBe(refused);
});

test("a write taken after the close reaches no file, and the log says whose", async () => {
  const history = heldStorage<SessionHistory>();
  const logged: string[] = [];
  const profile = stores(
    { history: history.storage },
    { log: (_level, line) => logged.push(line) },
  );
  profile.handOff(S1);
  await profile.close();
  profile.take([stepOf(S1)]);
  expect(history.puts).toHaveLength(0);
  expect(logged).toEqual([
    expect.stringMatching(
      /a write of session "s1" was not taken: it was written after the daemon's close/,
    ),
  ]);
});

test("each store hears only its own writes, in the order the turn made them", () => {
  const session = heldStorage<SessionPicks>();
  const history = heldStorage<SessionHistory>();
  const profile = stores({ session: session.storage, history: history.storage });
  profile.handOff(S1);
  profile.handOff(S2);
  profile.take([stepOf(S2), pickOf(S2, "c"), pickOf(S1, "a")]);
  expect(session.puts).toEqual([
    { session: S2, value: picksOf({ pick: "c" }) },
    { session: S1, value: picksOf({ pick: "a" }) },
  ]);
  expect(history.puts).toEqual([{ session: S2, value: STEP }]);
});

// [LAW:no-silent-failure] The renderer holds no session it was not handed,
// so a write of one is the host's defect: not taken, and logged as an error.
test("a write of a session the renderer was never handed is not taken, and is an error", () => {
  const session = heldStorage<SessionPicks>();
  const logged: Array<[string, string]> = [];
  const profile = stores(
    { session: session.storage },
    { log: (level, line) => logged.push([level, line]) },
  );
  profile.take([pickOf(S1, "a")]);
  expect(session.puts).toEqual([]);
  expect(logged).toEqual([
    [
      "error",
      `a write of session "s1" was not taken: the renderer was never handed it`,
    ],
  ]);
});

// [LAW:no-ambient-temporal-coupling] The storage removed a session its
// renderer has yet to hear of. What the renderer writes of it meanwhile it
// wrote not knowing, and a removed session comes back only by a new hand-off.
test("a write of a session the storage removed is not taken until it is handed again", () => {
  const session = heldStorage<SessionPicks>();
  const logged: string[] = [];
  let remove: (session: SessionId) => void = () => {};
  const profile = stores(
    {
      session: session.storage,
      removed: (listener) => (remove = listener),
    },
    { log: (_level, line) => logged.push(line) },
  );
  const told: SessionId[] = [];
  profile.connect({
    configured: () => {},
    removed: (removed) => void told.push(removed),
  });
  profile.handOff(S1);
  profile.handOff(S2);

  remove(S1);
  // A session the renderer does not hold is nobody's to tell.
  remove(sessionIdOf("s3"));
  expect(told).toEqual([S1]);
  profile.take([pickOf(S1, "a"), pickOf(S2, "b")]);
  expect(session.puts.map(({ session: s }) => s)).toEqual([S2]);
  expect(logged).toEqual([
    expect.stringMatching(
      /a write of session "s1" was not taken: its directory was removed/,
    ),
  ]);
  // Still held until the renderer's turn for the removal lets go of it.
  expect(profile.handOff(S1)).toBeNull();

  profile.released(S1);
  expect(profile.handOff(S1)).not.toBeNull();
  profile.take([pickOf(S1, "a")]);
  expect(session.puts.map(({ session: s }) => s)).toEqual([S2, S1]);
});

// [LAW:single-enforcer] A new session that continues another starts from a
// copy of its files, decided once over every store, before it is handed.
describe("a continued session", () => {
  const S3 = sessionIdOf("s3");
  const rig = () => {
    const session = heldStorage<SessionPicks>({
      kind: "ok",
      sessions: new Map([[S1, picksOf({ pick: "a" })]]),
    });
    const history = heldStorage<SessionHistory>({
      kind: "ok",
      sessions: new Map([[S1, STEP]]),
    });
    const config = ephemeralSessionConfigs();
    config.write(S1, NORD);
    const profile = stores({
      session: session.storage,
      history: history.storage,
      config,
    });
    return { profile, config };
  };

  test("starts from a copy of every store its source keeps, which its hand-off reads", () => {
    const { profile } = rig();
    expect(profile.continued(S1, S2)).toBe("copied");
    expect(profile.handOff(S2)?.stored).toEqual({
      picks: picksOf({ pick: "a" }),
      config: NORD,
      history: STEP,
    });
  });

  test("keeps its own when any store holds anything of it", () => {
    const { profile, config } = rig();
    config.write(S2, "{}\n");
    expect(profile.continued(S1, S2)).toBe("not-new");
    expect(profile.handOff(S2)?.stored).toEqual({
      picks: null,
      config: "{}\n",
      history: null,
    });
  });

  test("copies nothing from a source no store holds anything of", () => {
    const { profile } = rig();
    expect(profile.continued(S3, S2)).toBe("source-not-held");
    expect(profile.handOff(S2)?.stored).toEqual({
      picks: null,
      config: null,
      history: null,
    });
  });
});
