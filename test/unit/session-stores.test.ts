// The host's stores of a renderer: a session is read from its files as it
// is handed, its writes are taken only while the renderer holds it, and a
// write a file refuses is told by its storage and still answers the next
// read. Every renderer's stores read and write one set of files.

import {
  RendererStores,
  SessionStores,
  ephemeralSessionStorage,
  type SessionStorage,
  type RendererHearing,
  type StoreHearing,
} from "../../src/daemon/session-stores";
import { rendererNameOf } from "../../src/daemon/foundations/renderer-name";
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

// The hand-off an input naming `session` makes, or null for one the renderer
// holds.
const handOff = (renderer: RendererStores, session: SessionId) =>
  renderer.moved({ kind: "names", session }).handed[0] ?? null;

// The sessions' one set of files, over `storage`.
// Every session's requests go to `main` unless `ownerOf` routes them.
function files(
  storage: Partial<SessionStorage> = {},
  hearing: Partial<StoreHearing> = {},
  ownerOf: (session: SessionId) => string = () => "main",
): SessionStores {
  return new SessionStores(
    { ...ephemeralSessionStorage(), ...storage },
    { ...NOT_HEARD, ...hearing },
    (session) => rendererNameOf(ownerOf(session)),
  );
}

// A renderer's stores over `shared`.
const rendererOver = (
  shared: SessionStores,
  hearing: Partial<RendererHearing> = {},
  name = "main",
): RendererStores =>
  new RendererStores(rendererNameOf(name), shared, {
    ...NOT_HEARD,
    ...hearing,
  });

function stores(
  storage: Partial<SessionStorage> = {},
  hearing: Partial<StoreHearing & RendererHearing> = {},
): RendererStores {
  return rendererOver(files(storage, hearing), hearing);
}

test("an upgrade takes the final files and only replaces changed settings", () => {
  let serving = false;
  const disk = ephemeralSessionStorage();
  const shared = new SessionStores(disk, NOT_HEARD, () =>
    serving ? rendererNameOf("main") : null,
  );
  const renderer = rendererOver(shared);
  renderer.moved({ kind: "restart", sessions: [S1, S2] });
  expect(shared.holding(S1)).toBeUndefined();
  disk.session.put(S2, picksOf({ pick: "last click" }));
  serving = true;
  expect(renderer.moved({ kind: "names", session: S1 })).toEqual({
    released: [],
    handed: [],
  });
  expect(shared.holding(S1)?.holder).toBe(renderer);
  expect(handOff(renderer, S2)?.stored.picks).toEqual(
    picksOf({ pick: "last click" }),
  );
  renderer.take([pickOf(S1, "new")]);
  expect(disk.session.read(S1).value).toEqual(picksOf({ pick: "new" }));
});

test("a session is handed once, read from its files, and again only once it is let go of", () => {
  const session = heldStorage<SessionPicks>({
    kind: "ok",
    sessions: new Map([[S1, picksOf({ pick: "a" })]]),
  });
  const handed: SessionId[] = [];
  const renderer = stores(
    { session: session.storage },
    { handed: (s) => handed.push(s) },
  );
  expect(handOff(renderer, S1)).toEqual({
    session: S1,
    stored: {
      picks: picksOf({ pick: "a" }),
      config: null,
      history: null,
      navigation: null,
      edit: null,
    },
  });
  expect(handOff(renderer, S1)).toBeNull();
  expect(renderer.holds(S1)).toBe(true);
  renderer.released(S1);
  expect(renderer.holds(S1)).toBe(false);
  expect(handOff(renderer, S1)?.stored.picks).toEqual(picksOf({ pick: "a" }));
  // Every hand-off is one the collector's sweep will let go of.
  expect(handed).toEqual([S1, S1]);
});

test("a handoff adopts compatible legacy harmony picks into the actual config before releasing their originals", () => {
  const storage = ephemeralSessionStorage();
  storage.config.write(
    S1,
    "{ /* keep */ globals: { padding: 2, harmonyRun: 6 } }",
  );
  storage.session.put(
    S1,
    picksOf({
      harmonyCount: "4",
      harmonySpread: "13",
      harmonyRun: "3",
      menu: "open",
    }),
  );
  const host = stores(storage);
  const first = handOff(host, S1)!.stored;
  expect(storage.config.read(S1)).toContain("/* keep */");
  const renderer = new SessionState();
  renderer.take(S1, first.picks, first.config);
  expect(renderer.get(S1, "harmonyCount")).toBe("4");
  expect(renderer.get(S1, "harmonyRun")).toBe("6");
  expect(renderer.get(S1, "harmonySpread")).toBeNull();
  expect(renderer.get(S1, "padding")).toBe("2");
  expect(renderer.configProblems(S1)).toEqual(
    expect.arrayContaining([
      expect.stringContaining("legacy harmonySpread"),
      expect.stringContaining("legacy harmonyRun"),
    ]),
  );
  host.take(renderer.drain());
  expect(storage.session.read(S1).value).toEqual({
    harmonySpread: "13",
    "candybar.legacyPick.harmonyRun.3": "3",
    menu: "open",
  });
  host.released(S1);
  const again = handOff(host, S1)!.stored;
  expect(again).toEqual({ ...first, picks: storage.session.read(S1).value });
  const next = new SessionState();
  next.take(S1, again.picks, again.config);
  expect(next.drain()).toEqual([]);
  expect(next.configProblems(S1)).toEqual(
    expect.arrayContaining(renderer.configProblems(S1)),
  );
  next.clear(S1, "harmonyRun");
  host.take([...next.drain(), ...next.drainConfigs()]);
  host.released(S1);
  expect(handOff(host, S1)!.stored.config).not.toContain("harmonyRun");
});

test.each(["{ globals: ", "{ globals: { harmonyCount: 'manual' } }"])(
  "legacy adoption preserves unreadable or malformed config text (%s)",
  (text) => {
    const storage = ephemeralSessionStorage();
    storage.config.write(S1, text);
    storage.session.put(S1, picksOf({ harmonyCount: "4" }));
    const host = stores(storage);
    const { picks, config } = handOff(host, S1)!.stored;
    const state = new SessionState();
    state.take(S1, picks, config);
    expect(state.get(S1, "harmonyCount")).toBeNull();
    expect(state.configProblems(S1)).toContainEqual(
      expect.stringContaining("legacy harmonyCount"),
    );
    state.set(S1, SETTINGS_ANCHOR, SETTINGS_OPEN);
    host.take([...state.drain(), ...state.drainConfigs()]);
    expect(storage.config.read(S1)).toBe(text);
    expect(storage.session.read(S1).value?.harmonyCount).toBe("4");
  },
);

test("a first config adopts legacy harmony and pre-config settings together", () => {
  const storage = ephemeralSessionStorage();
  storage.session.put(S1, picksOf({ theme: "nord", harmonyCount: "4" }));
  const host = stores(storage);
  const { picks, config } = handOff(host, S1)!.stored;
  const state = new SessionState();
  state.take(S1, picks, config);
  expect(state.get(S1, "harmonyCount")).toBe("4");
  expect(state.get(S1, "theme")).toBe("nord");
  host.take(state.drain());
  expect(storage.session.read(S1).value).toBeNull();
  expect(storage.config.read(S1)).toBe(config);
});

test("a refused adoption retains a legacy value through an unrelated write and retries on the next handoff", () => {
  const storage = ephemeralSessionStorage();
  storage.session.put(
    S1,
    picksOf({ harmonyCount: "4", harmonySpread: "private-text" }),
  );
  let writable = false;
  const host = stores({
    ...storage,
    config: {
      ...storage.config,
      write: (sid, text) => {
        if (!writable) throw new Error("write refused");
        storage.config.write(sid, text);
      },
    },
  });
  const take = () => {
    const { picks, config } = handOff(host, S1)!.stored;
    const renderer = new SessionState();
    renderer.take(S1, picks, config);
    return renderer;
  };
  const failed = take();
  expect(failed.get(S1, "harmonyCount")).toBeNull();
  failed.set(S1, SETTINGS_ANCHOR, SETTINGS_OPEN);
  host.take([...failed.drain(), ...failed.drainConfigs()]);
  expect(storage.session.read(S1).value).toMatchObject({
    harmonyCount: "4",
    harmonySpread: "private-text",
  });
  host.released(S1);
  writable = true;
  const retried = take();
  expect(retried.get(S1, "harmonyCount")).toBe("4");
  host.take(retried.drain());
  expect(storage.session.read(S1).value).toEqual({
    [SETTINGS_ANCHOR]: SETTINGS_OPEN,
    harmonySpread: "private-text",
  });
});

test("a renderer built again restores a committed menu and confirmation without restoring edit-mode keys", () => {
  const renderer = stores();
  const first = new SessionState();
  const { stored } = handOff(renderer, S1)!;
  first.take(S1, stored.picks, stored.config);
  first.set(S1, SETTINGS_ANCHOR, SETTINGS_OPEN);
  const arm = commandTray("commands.").actions["commands.clear.arm"]!;
  if (!("set" in arm && "to" in arm)) throw new Error("Expected a set action");
  first.set(S1, arm.set, arm.to);
  first.set(S1, EDIT_MODE_KEY, EDIT_MODE_ARRANGE);
  renderer.take(first.drain());

  const [again] = renderer.moved({ kind: "restart", sessions: [S1] }).handed;
  const replacement = new SessionState();
  replacement.take(S1, again!.stored.picks, again!.stored.config);
  expect(replacement.get(S1, SETTINGS_ANCHOR)).toBe(SETTINGS_OPEN);
  expect(replacement.get(S1, arm.set)).toBe(arm.to);
  expect(replacement.get(S1, EDIT_MODE_KEY)).toBeNull();
});

// [LAW:no-ambient-temporal-coupling] A start hands every session it opens and
// lets go of every other: a session the renderer held before its restart is
// handed again by the next input that names it.
test("a start lets go of every session held before it, and hands the sessions it opens", () => {
  const renderer = stores();
  handOff(renderer, S1);
  const moved = renderer.moved({ kind: "restart", sessions: [S2] });
  expect(moved.released).toEqual([S1]);
  expect(moved.handed.map(({ session }) => session)).toEqual([S2]);
  expect(renderer.holds(S1)).toBe(false);
  expect(renderer.holds(S2)).toBe(true);
});

test("an input that ends a session lets go of it, and one that names none hands nothing", () => {
  const renderer = stores();
  handOff(renderer, S1);
  expect(renderer.moved({ kind: "names", session: null })).toEqual({
    released: [],
    handed: [],
  });
  expect(renderer.moved({ kind: "ends", session: S1 })).toEqual({
    released: [S1],
    handed: [],
  });
  expect(renderer.holds(S1)).toBe(false);
});

// [LAW:single-enforcer] One renderer holds a session at a time: the one its
// requests go to. Another an input names it to is handed its files to answer
// from, and none of that one's writes lands over what the holder writes.
describe("a session two renderers are handed", () => {
  const rig = () => {
    const session = heldStorage<SessionPicks>({
      kind: "ok",
      sessions: new Map([[S1, picksOf({ pick: "a" })]]),
    });
    const logged: string[] = [];
    const lost: string[] = [];
    const log = (_level: unknown, text: string) => void logged.push(text);
    const hearing = { log, lost: (text: string) => void lost.push(text) };
    let route = "main";
    const shared = files({ session: session.storage }, { log }, () => route);
    return {
      session,
      logged,
      lost,
      routeTo: (name: string) => (route = name),
      main: rendererOver(shared, hearing, "main"),
      juiced: rendererOver(shared, hearing, "juiced"),
    };
  };

  test("lands only the writes of the renderer its requests go to", () => {
    const { session, logged, lost, routeTo, main, juiced } = rig();
    handOff(main, S1);
    routeTo("juiced");
    expect(handOff(juiced, S1)?.stored.picks).toEqual(picksOf({ pick: "a" }));
    main.take([pickOf(S1, "stale")]);
    juiced.take([pickOf(S1, "b")]);
    expect(session.puts.map(({ value }) => value)).toEqual([
      picksOf({ pick: "b" }),
    ]);
    expect(logged).toEqual(['session "s1" moved from renderer main to juiced']);
    // The person's change that did not land is said on the bar.
    expect(lost).toEqual([
      expect.stringMatching(
        /^renderer main's session-state write of session "s1" was not taken: the session's requests go to renderer juiced/,
      ),
    ]);
  });

  // An input that names the session to the renderer it moved from (a click
  // on a link that renderer drew) is answered from the files as they stand,
  // and takes nothing from the holder.
  test("hands the renderer it moved from the files as they stand, and keeps the hold where its requests go", () => {
    const { session, main, juiced, routeTo } = rig();
    handOff(main, S1);
    routeTo("juiced");
    handOff(juiced, S1);
    juiced.take([pickOf(S1, "b")]);
    expect(main.moved({ kind: "names", session: S1 })).toEqual({
      released: [S1],
      handed: [
        {
          session: S1,
          stored: expect.objectContaining({ picks: picksOf({ pick: "b" }) }),
        },
      ],
    });
    main.take([pickOf(S1, "stale")]);
    expect(handOff(juiced, S1)).toBeNull();
    juiced.take([pickOf(S1, "c")]);
    expect(session.puts.map(({ value }) => value)).toEqual([
      picksOf({ pick: "b" }),
      picksOf({ pick: "c" }),
    ]);
  });

  test("goes back to the renderer it left when its requests go there again", () => {
    const { session, main, juiced, routeTo } = rig();
    handOff(main, S1);
    routeTo("juiced");
    handOff(juiced, S1);
    juiced.take([pickOf(S1, "b")]);
    routeTo("main");
    expect(handOff(main, S1)?.stored.picks).toEqual(picksOf({ pick: "b" }));
    juiced.take([pickOf(S1, "stale")]);
    main.take([pickOf(S1, "c")]);
    expect(session.puts.map(({ value }) => value)).toEqual([
      picksOf({ pick: "b" }),
      picksOf({ pick: "c" }),
    ]);
  });

  test("keeps the holder's hold when the renderer it moved from lets go", () => {
    const { session, main, juiced, routeTo } = rig();
    handOff(main, S1);
    routeTo("juiced");
    handOff(juiced, S1);
    main.moved({ kind: "ends", session: S1 });
    expect(main.holds(S1)).toBe(false);
    expect(handOff(juiced, S1)).toBeNull();
    juiced.take([pickOf(S1, "b")]);
    expect(session.puts.map(({ value }) => value)).toEqual([
      picksOf({ pick: "b" }),
    ]);
  });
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
  const renderer = stores(
    { session: session.storage },
    { reported: (reports) => reported.push(...reports) },
  );
  handOff(renderer, S2);
  expect(reported).toEqual([]);
  expect(handOff(renderer, S1)?.stored.picks).toBeNull();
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
  const renderer = stores(
    { history: history.storage },
    { told: (standing) => told.push(standing) },
  );
  handOff(renderer, S1);
  renderer.take([stepOf(S1), pickOf(S1, "a")]);
  expect(told).toEqual([
    { store: "Settings history", file: "/state/history.json", behind: error },
  ]);
  renderer.released(S1);
  expect(handOff(renderer, S1)?.stored).toEqual({
    picks: picksOf({ pick: "a" }),
    config: null,
    history: STEP,
    navigation: null,
    edit: null,
  });
});

// [LAW:single-enforcer] Each write its own error boundary: one whose taking
// throws costs the others none of their share, and the turn still says it
// threw.
test("a write whose taking throws leaves the other writes their share", () => {
  const history = heldStorage<SessionHistory>();
  const renderer = stores({
    session: heldStorage<SessionPicks>(undefined, {
      put: () => {
        throw new Error("a put that throws");
      },
    }).storage,
    history: history.storage,
  });
  handOff(renderer, S1);
  expect(() => renderer.take([pickOf(S1, "a"), stepOf(S1)])).toThrow(
    "a put that throws",
  );
  expect(history.puts).toEqual([{ session: S1, value: STEP }]);
});

// [LAW:no-silent-failure] A shutdown that lost state says so.
test("a close whose flush the file refuses rejects with the file's error", async () => {
  const refused = Object.assign(new Error("ENOSPC: no space"), {
    code: "ENOSPC",
  });
  const shared = files({
    session: heldStorage<SessionPicks>(undefined, {
      flush: () => Promise.reject(refused),
    }).storage,
  });
  await expect(shared.close()).rejects.toBe(refused);
});

test("a config write taken after the close reaches no file, and the log says whose", async () => {
  const config = ephemeralSessionConfigs();
  const logged: string[] = [];
  const renderer = stores(
    { config },
    { log: (_level, line) => logged.push(line) },
  );
  handOff(renderer, S1);
  renderer.close();
  renderer.take([
    { kind: "put", store: "session-config", key: S1, value: NORD, was: null },
  ]);
  expect(config.read(S1)).toBeNull();
  expect(logged).toEqual([
    `renderer main's session-config write of session "s1" was not taken: it was written after the daemon's close, so it reached no file`,
  ]);
});

test("a write taken after the close reaches no file, and the log says whose", async () => {
  const history = heldStorage<SessionHistory>();
  const logged: string[] = [];
  const renderer = stores(
    { history: history.storage },
    { log: (_level, line) => logged.push(line) },
  );
  handOff(renderer, S1);
  renderer.close();
  renderer.take([stepOf(S1)]);
  expect(history.puts).toHaveLength(0);
  expect(logged).toEqual([
    expect.stringMatching(
      /renderer main's settings-history write of session "s1" was not taken: it was written after the daemon's close/,
    ),
  ]);
});

test("each store hears only its own writes, in the order the turn made them", () => {
  const session = heldStorage<SessionPicks>();
  const history = heldStorage<SessionHistory>();
  const renderer = stores({
    session: session.storage,
    history: history.storage,
  });
  handOff(renderer, S1);
  handOff(renderer, S2);
  renderer.take([stepOf(S2), pickOf(S2, "c"), pickOf(S1, "a")]);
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
  const renderer = stores(
    { session: session.storage },
    { log: (level, line) => logged.push([level, line]) },
  );
  renderer.take([pickOf(S1, "a")]);
  expect(session.puts).toEqual([]);
  expect(logged).toEqual([
    [
      "error",
      `renderer main's session-state write of session "s1" was not taken: the renderer was never handed it`,
    ],
  ]);
});

// [LAW:no-silent-failure] A refusal is said as it is made: a removal too,
// and whatever a sibling write's taking throws.
test("a refused write is said whatever its value, and whatever a sibling write throws", () => {
  const logged: string[] = [];
  const renderer = stores(
    {
      session: heldStorage<SessionPicks>(undefined, {
        put: () => {
          throw new Error("a put that throws");
        },
      }).storage,
    },
    { log: (_level, line) => logged.push(line) },
  );
  handOff(renderer, S1);
  expect(() =>
    renderer.take([
      { kind: "put", store: "session-state", key: S2, value: null },
      pickOf(S1, "a"),
    ]),
  ).toThrow("a put that throws");
  expect(logged).toEqual([
    `renderer main's session-state write of session "s2" was not taken: the renderer was never handed it`,
  ]);
});

// [LAW:no-ambient-temporal-coupling] The storage removed a session its
// renderer has yet to hear of. What the renderer writes of it meanwhile it
// wrote not knowing, and a removed session comes back only by a new hand-off.
test("a write of a session the storage removed is not taken until it is handed again", () => {
  const session = heldStorage<SessionPicks>();
  const logged: string[] = [];
  let remove: (session: SessionId) => void = () => {};
  const renderer = stores(
    {
      session: session.storage,
      removed: (listener) => (remove = listener),
    },
    { log: (_level, line) => logged.push(line) },
  );
  const told: SessionId[] = [];
  renderer.connect({
    configured: () => {},
    removed: (removed) => void told.push(removed),
  });
  handOff(renderer, S1);
  handOff(renderer, S2);

  remove(S1);
  // A session the renderer does not hold is nobody's to tell.
  remove(sessionIdOf("s3"));
  expect(told).toEqual([S1]);
  renderer.take([pickOf(S1, "a"), pickOf(S2, "b")]);
  expect(session.puts.map(({ session: s }) => s)).toEqual([S2]);
  expect(logged).toEqual([
    expect.stringMatching(
      /renderer main's session-state write of session "s1" was not taken: its directory was removed/,
    ),
  ]);
  // Still held until the renderer's turn for the removal lets go of it.
  expect(handOff(renderer, S1)).toBeNull();

  renderer.released(S1);
  expect(handOff(renderer, S1)).not.toBeNull();
  renderer.take([pickOf(S1, "a")]);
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
    const shared = files({
      session: session.storage,
      history: history.storage,
      config,
    });
    return { renderer: rendererOver(shared), config, shared };
  };

  test("starts from a copy of every store its source keeps, which its hand-off reads", () => {
    const { renderer: renderer, shared } = rig();
    expect(shared.continued(S1, S2)).toBe("copied");
    expect(handOff(renderer, S2)?.stored).toEqual({
      picks: picksOf({ pick: "a" }),
      config: NORD,
      history: STEP,
      navigation: null,
      edit: null,
    });
  });

  test("keeps its own when any store holds anything of it", () => {
    const { renderer: renderer, config, shared } = rig();
    config.write(S2, "{}\n");
    expect(shared.continued(S1, S2)).toBe("not-new");
    expect(handOff(renderer, S2)?.stored).toEqual({
      picks: null,
      config: "{}\n",
      history: null,
      navigation: null,
      edit: null,
    });
  });

  test("copies nothing from a source no store holds anything of", () => {
    const { renderer: renderer, shared } = rig();
    expect(shared.continued(S3, S2)).toBe("source-empty");
    expect(handOff(renderer, S2)?.stored).toEqual({
      picks: null,
      config: null,
      history: null,
      navigation: null,
      edit: null,
    });
  });

  // [LAW:single-enforcer] A session a renderer holds is served already, so it
  // is not new, whatever its files hold.
  test("keeps its own when a renderer already holds it", () => {
    const { renderer: renderer, shared } = rig();
    handOff(renderer, S2);
    expect(shared.continued(S1, S2)).toBe("not-new");
    renderer.released(S2);
    expect(handOff(renderer, S2)?.stored.picks).toBeNull();
  });

  // [LAW:one-source-of-truth] A session's files are the session's, so the
  // renderer the new session is routed to copies what another renderer's
  // session left.
  test("copies its source's files whichever renderer served the source", () => {
    const { renderer: source, shared } = rig();
    handOff(source, S1);
    const target = rendererOver(shared);
    expect(shared.continued(S1, S2)).toBe("copied");
    expect(handOff(target, S2)?.stored).toEqual({
      picks: picksOf({ pick: "a" }),
      config: NORD,
      history: STEP,
      navigation: null,
      edit: null,
    });
  });

  // [LAW:no-silent-failure] A source that cannot be read is no source that
  // holds nothing: its file stands on the bar, and the log line says which.
  test("says a source it could not read, and the file stands on the bar", () => {
    const reported: StoreReport[] = [];
    const unread = { session: S1, part: null, why: "state.json is not JSON" };
    const shared = files(
      {
        session: heldStorage<SessionPicks>(
          { kind: "ok", sessions: new Map(), dropped: [unread] },
          { file: "/state/sessions/*/state.json" },
        ).storage,
      },
      { reported: (reports) => reported.push(...reports) },
    );
    expect(shared.continued(S1, S2)).toBe("source-unreadable");
    expect(reported).toEqual([
      {
        store: "Session picks",
        file: "/state/sessions/*/state.json",
        found: { kind: "read", sessions: 0, dropped: [unread] },
      },
    ]);
  });

  // [LAW:one-type-per-behavior] Every store's source reads and copies alike:
  // one that cannot be read is said by its own file, whichever store it is.
  test("says a source config layer it could not read, by the source's file", () => {
    const told: StoreStanding[] = [];
    const refused = new Error("EACCES: permission denied");
    const shared = files(
      {
        config: {
          ...ephemeralSessionConfigs(),
          fileOf: (session) => `/state/sessions/${session}/config.json5`,
          read: (session) => {
            if (session === S1) throw refused;
            return null;
          },
        },
      },
      { told: (standing) => told.push(standing) },
    );
    expect(shared.continued(S1, S2)).toBe("source-unreadable");
    expect(told).toEqual([
      {
        store: "Session config",
        file: "/state/sessions/s1/config.json5",
        behind: refused,
      },
    ]);
  });

  // [LAW:no-silent-failure] A copy the target's file refuses is the target
  // file's failure, standing on the bar by its name; the source was read, so
  // the copy is what the outcome says.
  test("a copy the target's config file refuses stands on the bar by the target's file", () => {
    const told: StoreStanding[] = [];
    const full = new Error("ENOSPC: no space left");
    const configs = ephemeralSessionConfigs();
    configs.write(S1, NORD);
    const shared = files(
      {
        session: heldStorage<SessionPicks>({
          kind: "ok",
          sessions: new Map([[S1, picksOf({ pick: "a" })]]),
        }).storage,
        history: heldStorage<SessionHistory>({
          kind: "ok",
          sessions: new Map([[S1, STEP]]),
        }).storage,
        config: {
          ...configs,
          fileOf: (session) => `/state/sessions/${session}/config.json5`,
          write: (session, text) => {
            if (session === S2) throw full;
            configs.write(session, text);
          },
        },
      },
      { told: (standing) => told.push(standing) },
    );
    expect(shared.continued(S1, S2)).toBe("copied");
    expect(told).toEqual([
      {
        store: "Session config",
        file: "/state/sessions/s2/config.json5",
        behind: full,
      },
    ]);
    expect(handOff(rendererOver(shared), S2)?.stored).toEqual({
      picks: picksOf({ pick: "a" }),
      config: null,
      history: STEP,
      navigation: null,
      edit: null,
    });
  });

  test("keeps its own when its own file cannot be read", () => {
    const shared = files({
      session: heldStorage<SessionPicks>({
        kind: "ok",
        sessions: new Map([[S1, picksOf({ pick: "a" })]]),
        dropped: [{ session: S2, part: null, why: "state.json is not JSON" }],
      }).storage,
    });
    expect(shared.continued(S1, S2)).toBe("not-new");
  });
});
