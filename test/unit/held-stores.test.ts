// The host's held stores: a write a file refuses is told by its storage, and
// the write is still held.

import {
  HeldStores,
  ephemeralProfile,
  type ProfileStorage,
} from "../../src/daemon/held-stores";
import { commandTray } from "../../src/config/command-tray";
import { SETTINGS_ANCHOR, SETTINGS_OPEN } from "../../src/config/door";
import { EDIT_MODE_KEY } from "../../src/config/reserved-names";
import { EDIT_MODE_ARRANGE } from "../../src/config/loader/edit-mode";
import { SessionState } from "../../src/renderer/session-state";

import { sessionIdOf } from "../../src/daemon/foundations/session-id";
import { heldClock } from "../helpers/held-clock";
import { heldStorage, NOT_HEARD } from "../helpers/held-storage";
import type { StoreStanding } from "../../src/daemon/foundations/stored-file";
import type { SessionHistory } from "../../src/renderer-interface/history-storage";
import { picksOf } from "../helpers/stored-state";
import type { SessionPicks } from "../../src/renderer-interface/stored-state";

const S1 = sessionIdOf("s1");
const S2 = sessionIdOf("s2");
const STEP = { past: [], future: [] };

function held(
  storage: Partial<ProfileStorage>,
  told: (standing: StoreStanding) => void = () => {},
): HeldStores {
  const stores = new HeldStores(
    { ...ephemeralProfile(), ...storage },
    heldClock(new Date(1_000_000)),
    told,
    NOT_HEARD,
  );
  stores.load();
  return stores;
}

test("a replacement restores a committed menu and confirmation without restoring edit-mode keys", () => {
  const stores = held({});
  const first = new SessionState(stores.current().sessions);
  first.set(S1, SETTINGS_ANCHOR, SETTINGS_OPEN);
  const arm = commandTray("commands.").actions["commands.clear.arm"]!;
  if (!("set" in arm && "to" in arm)) throw new Error("Expected a set action");
  first.set(S1, arm.set, arm.to);
  first.set(S1, EDIT_MODE_KEY, EDIT_MODE_ARRANGE);
  stores.take(first.drain());

  const replacement = new SessionState(stores.current().sessions);
  expect(replacement.get(S1, SETTINGS_ANCHOR)).toBe(SETTINGS_OPEN);
  expect(replacement.get(S1, arm.set)).toBe(arm.to);
  expect(replacement.get(S1, EDIT_MODE_KEY)).toBeNull();
});

// [LAW:no-silent-failure] A file that refuses a write is told by its storage,
// not thrown into the turn that made it, and what the turn changed is held.
test("a history its file refuses is told, and the step is still held", () => {
  const told: StoreStanding[] = [];
  const error = new Error("ENOSPC");
  const history = heldStorage<SessionHistory>(undefined, {
    file: "/state/history.json",
    save: () => history.land({ ok: false, error }),
  });
  const stores = held({ history: history.storage }, (standing) =>
    told.push(standing),
  );
  stores.take([
    { kind: "put", store: "settings-history", key: S1, value: STEP },
    {
      kind: "put",
      store: "session-state",
      key: S1,
      value: picksOf({ pick: "a" }),
    },
  ]);
  expect(told).toEqual([
    {
      store: "Settings history",
      file: "/state/history.json",
      behind: error,
    },
  ]);
  expect(stores.current().history[S1]).toEqual(STEP);
  expect(stores.current().sessions[S1]).toEqual({ pick: "a" });
});

// [LAW:single-enforcer] Each store its own error boundary: one whose taking
// throws costs the other none of its share, and the turn still says it threw.
test("a store whose taking throws leaves the other store its share", () => {
  const stores = held({
    session: heldStorage<SessionPicks>(undefined, {
      save: () => {
        throw new Error("a save that throws");
      },
    }).storage,
  });
  expect(() =>
    stores.take([
      { kind: "put", store: "settings-history", key: S1, value: STEP },
      {
        kind: "put",
        store: "session-state",
        key: S1,
        value: picksOf({ pick: "a" }),
      },
    ]),
  ).toThrow("a save that throws");
  expect(stores.current().history[S1]).toEqual(STEP);
  expect(stores.current().sessions[S1]).toEqual({ pick: "a" });
});

// [LAW:no-silent-failure] A shutdown that lost state says so.
test("a close whose flush the file refuses rejects with the file's error", async () => {
  const refused = Object.assign(new Error("ENOSPC: no space"), {
    code: "ENOSPC",
  });
  const stores = held({
    session: heldStorage<SessionPicks>(undefined, {
      flush: () => Promise.reject(refused),
    }).storage,
  });
  await expect(stores.close()).rejects.toBe(refused);
});

test("writes taken after the close are held, and none is written", async () => {
  const history = heldStorage<SessionHistory>();
  const stores = held({ history: history.storage });
  await stores.close();
  stores.take([
    { kind: "put", store: "settings-history", key: S1, value: STEP },
  ]);
  expect(history.saves).toHaveLength(0);
  expect(stores.current().history[S1]).toEqual(STEP);
});

test("each store hears only its own writes, in the order the turn made them", () => {
  const session = heldStorage<SessionPicks>({
    kind: "ok",
    sessions: new Map([
      [S1, picksOf({ pick: "a" })],
      [S2, picksOf({ pick: "b" })],
    ]),
  });
  const history = heldStorage<SessionHistory>();
  const stores = held({ session: session.storage, history: history.storage });
  stores.take([
    { kind: "heard", store: "session-state", key: S1 },
    { kind: "put", store: "settings-history", key: S2, value: STEP },
    {
      kind: "put",
      store: "session-state",
      key: S2,
      value: picksOf({ pick: "c" }),
    },
  ]);
  expect([...session.saves.at(-1)!]).toEqual([
    [S1, picksOf({ pick: "a" })],
    [S2, picksOf({ pick: "c" })],
  ]);
  expect([...history.saves.at(-1)!]).toEqual([[S2, STEP]]);
});

test("a boot read before the load is refused", () => {
  const stores = new HeldStores(
    ephemeralProfile(),
    heldClock(new Date(1_000_000)),
    () => {},
    NOT_HEARD,
  );
  expect(() => stores.current()).toThrow(
    "Session picks is read before its load",
  );
});

// [LAW:no-ambient-temporal-coupling] The storage removed a session its
// renderer has yet to hear of. What the renderer writes of it meanwhile it
// wrote not knowing, and a removed session comes back only by a new request.
test("a write of a session the storage removed is not taken until its renderer has heard", async () => {
  const session = heldStorage<SessionPicks>();
  const logged: string[] = [];
  let remove: (session: typeof S1) => void = () => {};
  const stores = new HeldStores(
    {
      ...ephemeralProfile(),
      session: session.storage,
      removed: (listener) => (remove = listener),
    },
    heldClock(new Date(1_000_000)),
    () => {},
    { ...NOT_HEARD, log: (_level, line) => logged.push(line) },
  );
  stores.load();
  let heard: () => void = () => {};
  const told: string[] = [];
  stores.connect({
    configured: () => {},
    removed: (removed) => {
      told.push(removed);
      return new Promise<void>((resolve) => (heard = resolve));
    },
  });

  remove(S1);
  expect(told).toEqual([S1]);
  const put = (key: typeof S1) =>
    ({
      kind: "put",
      store: "session-state",
      key,
      value: picksOf({ pick: "a" }),
    }) as const;
  stores.take([put(S1), put(S2)]);
  expect([...session.saves.at(-1)!.keys()]).toEqual([S2]);
  expect(logged).toEqual([
    expect.stringMatching(/a write of session "s1" was not taken/),
  ]);

  // The renderer's turn for the removal settled: the session is as any other.
  heard();
  await Promise.resolve();
  stores.take([put(S1)]);
  expect([...session.saves.at(-1)!.keys()]).toEqual([S2, S1]);
});

test("every session a turn wrote is in use before any of its writes reaches a file", () => {
  const order: string[] = [];
  const session = heldStorage<SessionPicks>(undefined, {
    save: () => order.push("save"),
  });
  const stores = held({
    session: session.storage,
    heard: (key) => order.push(`heard ${key}`),
  });
  stores.take([
    {
      kind: "put",
      store: "session-state",
      key: S1,
      value: picksOf({ pick: "a" }),
    },
    { kind: "put", store: "settings-history", key: S2, value: STEP },
  ]);
  expect(order).toEqual(["heard s1", "heard s2", "save"]);
});
