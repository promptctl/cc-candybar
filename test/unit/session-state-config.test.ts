// [LAW:verifiable-goals] A session's settings are its config layer's: a pick
// of one is written there and nowhere else, what the layer's file says
// replaces them, and the host hands each session in and lets go of it.

import { SessionState } from "../../src/renderer/session-state";
import { sessionIdOf } from "../../src/daemon/foundations/session-id";
import { picksOf } from "../helpers/stored-state";
import { placementDraftKey } from "../../src/config/placement-identity";

const S1 = sessionIdOf("s1");
const S2 = sessionIdOf("s2");
const MENU = "candybar.menu";
const layer = (globals: string): string =>
  `{\n  globals: {\n${globals}  },\n}\n`;

// One turn's writes: the picks' store drained first, as a turn drains it.
const turn = (state: SessionState) => [
  ...state.drain(),
  ...state.drainConfigs(),
];

test("a setting picked is written to the session's config layer, and what else it holds beside it", () => {
  const state = new SessionState();
  state.take(S1, null, null);
  state.setBatch(S1, [
    { key: "theme", value: "nord" },
    { key: MENU, value: "open" },
  ]);
  expect(turn(state)).toEqual([
    { kind: "put", store: "session-state", key: S1, value: { [MENU]: "open" } },
    {
      kind: "put",
      store: "session-config",
      key: S1,
      value: layer(`    palette: "nord",\n`),
      was: null,
    },
  ]);
  // The next change is written from the text the last one left.
  state.set(S1, "padding", "2");
  expect(turn(state)).toEqual([
    { kind: "put", store: "session-state", key: S1, value: { [MENU]: "open" } },
    {
      kind: "put",
      store: "session-config",
      key: S1,
      value: layer(`    palette: "nord",\n    padding: 2,\n`),
      was: layer(`    palette: "nord",\n`),
    },
  ]);
  // A pick that leaves takes its setting out, and the last one the layer.
  state.clear(S1, "theme");
  state.clear(S1, "padding");
  expect(turn(state).at(-1)).toMatchObject({
    store: "session-config",
    value: null,
  });
});

test("the settings a session picks are what its layer holds, whoever wrote them", () => {
  const placed = placementDraftKey(
    { preset: "default", id: "clock", segment: "clock" },
    "n",
  );
  const state = new SessionState();
  state.take(S1, null, null);
  state.take(S2, null, null);
  state.setBatch(S1, [
    { key: "theme", value: "nord" },
    { key: MENU, value: "open" },
  ]);
  // Another program's write: a setting, a placement's, and a field no
  // session can pick, which decides nothing and so is no pick.
  state.configured(
    S1,
    `{ globals: { palette: "nord", padding: 4, nope: 1 }, placements: { ${JSON.stringify(placed)}: "7" } }`,
  );
  expect([...state.picked(S1)].sort()).toEqual(
    ["padding", "theme", placed].sort(),
  );
  expect([...state.picked(S2)]).toEqual([]);
});

test("what the layer's file says replaces the session's settings, and nothing else it holds", () => {
  const state = new SessionState();
  state.take(S1, null, null);
  state.setBatch(S1, [
    { key: "theme", value: "nord" },
    { key: "padding", value: "2" },
    { key: MENU, value: "open" },
  ]);
  turn(state);
  const before = state.revision(S1);
  state.configured(
    S1,
    `{ globals: { palette: "dracula", transitions: true } }`,
  );
  expect(state.get(S1, "theme")).toBe("dracula");
  expect(state.get(S1, "transitions")).toBe("true");
  // A setting the file no longer holds is not picked.
  expect(state.get(S1, "padding")).toBeNull();
  expect(state.get(S1, MENU)).toBe("open");
  expect(state.revision(S1)).toBeGreaterThan(before);
  // What was handed in is not written back.
  expect(state.drain()).toEqual([
    { kind: "put", store: "session-state", key: S1, value: { [MENU]: "open" } },
  ]);
  expect(state.drainConfigs()).toEqual([]);
  // A file that goes takes the settings with it.
  state.configured(S1, null);
  expect(state.get(S1, "theme")).toBeNull();
  expect(state.get(S1, MENU)).toBe("open");
});

test("a layer that cannot be read picks nothing, says so, and refuses a setting aloud", () => {
  const state = new SessionState();
  state.take(S1, null, null);
  state.setBatch(S1, [
    { key: "theme", value: "nord" },
    { key: MENU, value: "open" },
  ]);
  turn(state);
  state.configured(S1, "{ globals: ");
  // The layer is the one home of a setting, so none is picked while it
  // does not read.
  expect(state.get(S1, "theme")).toBeNull();
  expect(state.configProblems(S1)).toEqual([
    expect.stringContaining("JSON5 syntax error"),
  ]);
  turn(state);
  // A click on a setting fails where its bar shows it, and writes nothing,
  // not even the pick that came with it.
  expect(() =>
    state.setBatch(S1, [
      { key: MENU, value: "shut" },
      { key: "theme", value: "dracula" },
    ]),
  ).toThrow(/cannot take a setting until it reads: JSON5 syntax error/);
  expect(state.get(S1, MENU)).toBe("open");
  expect(turn(state)).toEqual([]);
  // Any other pick is taken as ever.
  state.set(S1, MENU, "shut");
  expect(turn(state)).toEqual([
    { kind: "put", store: "session-state", key: S1, value: { [MENU]: "shut" } },
  ]);
  // The file mended: its settings are the session's again.
  state.configured(S1, `{ globals: { palette: "nord" } }`);
  expect(state.get(S1, "theme")).toBe("nord");
  expect(state.configProblems(S1)).toEqual([]);
});

test("a pick that is no value of its setting is refused aloud, and nothing holds it", () => {
  const state = new SessionState();
  state.take(S1, null, null);
  expect(() => state.set(S1, "padding", "wide")).toThrow(
    /"wide" is no value a session's config holds for padding/,
  );
  expect(state.get(S1, "padding")).toBeNull();
  expect(turn(state)).toEqual([]);
});

test("a session with only a layer of problems still says them", () => {
  const state = new SessionState();
  state.take(S1, null, `{ globals: { nothing: 1 } }`);
  expect(state.configProblems(S1)).toEqual([
    "`globals.nothing` is no setting a session can pick",
  ]);
  expect(state.configProblems(S2)).toEqual([]);
});

// [LAW:one-source-of-truth] The store holds what the host hands it: a layer
// heard for a session not handed in changes nothing, and a session handed in
// holding nothing is still held, so a layer heard for it is its own.
test("a layer heard for a session not handed in changes nothing, and one handed in empty takes it", () => {
  const state = new SessionState();
  expect(state.configured(S1, `{ globals: { palette: "nord" } }`)).toBe(false);
  expect(state.get(S1, "theme")).toBeNull();
  expect(turn(state)).toEqual([]);

  state.take(S1, null, null);
  expect(turn(state)).toEqual([]);
  expect(state.configured(S1, `{ globals: { palette: "nord" } }`)).toBe(true);
  expect(state.get(S1, "theme")).toBe("nord");
});

test("a session's layer is read as it is handed in, and decides over the picks kept beside it", () => {
  const state = new SessionState();
  state.take(
    S1,
    picksOf({ theme: "old", [MENU]: "open" }),
    `{ globals: { padding: 3 } }`,
  );
  state.take(S2, null, `{ globals: { palette: "nord" } }`);
  expect(state.get(S1, "padding")).toBe("3");
  expect(state.get(S1, "theme")).toBeNull();
  expect(state.get(S1, MENU)).toBe("open");
  expect(state.get(S2, "theme")).toBe("nord");
  // The picks' file held a setting, so it is written again without it.
  expect(turn(state)).toEqual([
    { kind: "put", store: "session-state", key: S1, value: { [MENU]: "open" } },
  ]);
});

test("settings kept among a session's picks, with no layer yet, are written to one at the first drain", () => {
  const state = new SessionState();
  state.take(S1, picksOf({ theme: "nord", [MENU]: "open" }), null);
  expect(state.get(S1, "theme")).toBe("nord");
  expect(turn(state)).toEqual([
    { kind: "put", store: "session-state", key: S1, value: { [MENU]: "open" } },
    {
      kind: "put",
      store: "session-config",
      key: S1,
      value: layer(`    palette: "nord",\n`),
      was: null,
    },
  ]);
});

test("a session the host lets go of is held no longer, and nothing is written back of it", () => {
  const state = new SessionState();
  state.take(S1, null, null);
  state.setBatch(S1, [
    { key: "theme", value: "nord" },
    { key: MENU, value: "open" },
  ]);
  turn(state);
  const before = state.revision(S1);
  state.release(S1);
  expect(state.get(S1, "theme")).toBeNull();
  expect(state.get(S1, MENU)).toBeNull();
  expect(state.revision(S1)).not.toBe(before);
  expect(state.size()).toBe(0);
  expect(turn(state)).toEqual([]);
  // A write it owed the host when the release came is owed no longer.
  state.take(S1, null, null);
  state.set(S1, "theme", "dracula");
  state.release(S1);
  expect(turn(state)).toEqual([]);
  // One it holds nothing of is no change.
  state.release(S2);
  expect(turn(state)).toEqual([]);
});

// [LAW:one-source-of-truth] The host's files are the authority: a session
// handed in again is what its files hold, whatever was held of it.
test("a session handed in again holds what its files hold", () => {
  const state = new SessionState();
  state.take(S1, null, null);
  state.set(S1, MENU, "open");
  turn(state);
  state.take(S1, picksOf({ [MENU]: "shut" }), null);
  expect(state.get(S1, MENU)).toBe("shut");
  expect(turn(state)).toEqual([]);
});

// [LAW:one-source-of-truth] The host decides which sessions there are. The
// store holds every one it is told of, and none of its own drops is a write
// that removes a session's config layer.
test("the store drops no session for being many, so no layer is removed for one", () => {
  const state = new SessionState();
  const ids = Array.from({ length: 300 }, (_, n) => sessionIdOf(`many-${n}`));
  for (const id of ids) {
    state.take(id, null, null);
    state.set(id, "theme", "nord");
  }
  expect(state.size()).toBe(300);
  expect(state.get(ids[0]!, "theme")).toBe("nord");
  expect(
    turn(state).filter(
      (write) => write.store === "session-config" && write.value === null,
    ),
  ).toEqual([]);
});

test("the last setting cleared leaves its session holding nothing, its layer's file gone, and its readers told", () => {
  const state = new SessionState();
  state.take(S1, null, null);
  state.set(S1, "theme", "nord");
  turn(state);
  const before = state.revision(S1);
  state.clear(S1, "theme");
  // Still served, so still held: it holds nothing.
  expect(state.size()).toBe(1);
  expect(state.get(S1, "theme")).toBeNull();
  expect(state.revision(S1)).toBeGreaterThan(before);
  expect(turn(state)).toEqual([
    { kind: "put", store: "session-state", key: S1, value: null },
    {
      kind: "put",
      store: "session-config",
      key: S1,
      value: null,
      was: layer(`    palette: "nord",\n`),
    },
  ]);
});

// [LAW:types-are-the-program] A session is held only as the host hands it
// in, so a write to one it never handed has nothing to write into: the click
// that made it fails aloud, and no bar draws a pick no file holds.
test("a write to a session the host never handed throws, and nothing holds it", () => {
  const state = new SessionState();
  expect(() => state.set(S1, MENU, "open")).toThrow(
    'session "s1" was not handed to this renderer, so nothing of it is written',
  );
  expect(() => state.clear(S1, MENU)).toThrow(/was not handed/);
  expect(state.get(S1, MENU)).toBeNull();
  expect(state.size()).toBe(0);
  expect(turn(state)).toEqual([]);
});
