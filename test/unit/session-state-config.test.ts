// [LAW:verifiable-goals] A session's settings are its config layer's: a pick
// of one is written there and nowhere else, what the layer's file says
// replaces them, and a session that continues another starts from a copy.

import { SessionState, continuation } from "../../src/renderer/session-state";
import { sessionIdOf } from "../../src/daemon/foundations/session-id";
import { picksOf } from "../helpers/stored-state";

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

test("what the layer's file says replaces the session's settings, and nothing else it holds", () => {
  const state = new SessionState();
  state.setBatch(S1, [
    { key: "theme", value: "nord" },
    { key: "padding", value: "2" },
    { key: MENU, value: "open" },
  ]);
  turn(state);
  const before = state.revision(S1);
  state.configured(
    S1,
    `{ globals: { palette: "dracula", experimentalPane: true } }`,
  );
  expect(state.get(S1, "theme")).toBe("dracula");
  expect(state.get(S1, "experimentalPane")).toBe("true");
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
  expect(() => state.set(S1, "padding", "wide")).toThrow(
    /"wide" is no value a session's config holds for padding/,
  );
  expect(state.get(S1, "padding")).toBeNull();
  expect(turn(state)).toEqual([]);
});

test("a session continued from one with nothing to copy says so", () => {
  const state = new SessionState();
  state.configured(S1, `{ globals: { nothing: 1 } }`);
  expect(continuation([state])(S1, S2)).toBe("nothing-to-copy");
  expect(state.get(S2, "theme")).toBeNull();
});

test("a session with only a layer of problems still says them", () => {
  const state = new SessionState();
  state.configured(S1, `{ globals: { nothing: 1 } }`);
  expect(state.configProblems(S1)).toEqual([
    "`globals.nothing` is no setting a session can pick",
  ]);
  expect(state.configProblems(S2)).toEqual([]);
});

test("a profile's layers are read as it starts, and decide over the picks kept beside them", () => {
  const state = new SessionState(
    { [S1]: picksOf({ theme: "old", [MENU]: "open" }) },
    {
      [S1]: `{ globals: { padding: 3 } }`,
      [S2]: `{ globals: { palette: "nord" } }`,
    },
  );
  expect(state.get(S1, "padding")).toBe("3");
  expect(state.get(S1, "theme")).toBeNull();
  expect(state.get(S1, MENU)).toBe("open");
  expect(state.get(S2, "theme")).toBe("nord");
  // The picks' file held a setting, so it is written again without it.
  expect(turn(state)).toEqual([
    { kind: "put", store: "session-state", key: S1, value: { [MENU]: "open" } },
  ]);
});

test("settings kept among a profile's picks, with no layer yet, are written to one at the first drain", () => {
  const state = new SessionState({
    [S1]: picksOf({ theme: "nord", [MENU]: "open" }),
  });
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

test("a session that continues another starts from a copy, and the two part from there", () => {
  const state = new SessionState();
  state.setBatch(S1, [
    { key: "theme", value: "nord" },
    { key: MENU, value: "open" },
  ]);
  turn(state);
  const continued = continuation([state]);
  expect(continued(S1, S2)).toBe("copied");
  expect(state.get(S2, "theme")).toBe("nord");
  expect(state.get(S2, MENU)).toBe("open");
  expect(turn(state)).toEqual([
    { kind: "put", store: "session-state", key: S2, value: { [MENU]: "open" } },
    {
      kind: "put",
      store: "session-config",
      key: S2,
      value: layer(`    palette: "nord",\n`),
      was: null,
    },
  ]);
  state.set(S2, "theme", "dracula");
  expect(state.get(S1, "theme")).toBe("nord");
  // One that already holds something is not new: it keeps its own.
  expect(continued(S1, S2)).toBe("not-new");
  expect(state.get(S2, "theme")).toBe("dracula");
  // And a session nothing is held of hands on nothing, and says so.
  expect(continued(sessionIdOf("gone"), sessionIdOf("s3"))).toBe(
    "source-not-held",
  );
});

test("a session the host removed is held no longer, and nothing is written back of it", () => {
  const state = new SessionState();
  state.setBatch(S1, [
    { key: "theme", value: "nord" },
    { key: MENU, value: "open" },
  ]);
  turn(state);
  const before = state.revision(S1);
  state.removed(S1);
  expect(state.get(S1, "theme")).toBeNull();
  expect(state.get(S1, MENU)).toBeNull();
  expect(state.revision(S1)).not.toBe(before);
  expect(state.size()).toBe(0);
  expect(turn(state)).toEqual([]);
  // A write it owed the host when the removal came is owed no longer.
  state.set(S1, "theme", "dracula");
  state.removed(S1);
  expect(turn(state)).toEqual([]);
  // One it holds nothing of is no change.
  state.removed(S2);
  expect(turn(state)).toEqual([]);
});

// [LAW:one-source-of-truth] The host decides which sessions there are. The
// store holds every one it is told of, and none of its own drops is a write
// that removes a session's config layer.
test("the store drops no session for being many, so no layer is removed for one", () => {
  const state = new SessionState();
  const ids = Array.from({ length: 300 }, (_, n) => sessionIdOf(`many-${n}`));
  for (const id of ids) state.set(id, "theme", "nord");
  expect(state.size()).toBe(300);
  expect(state.get(ids[0]!, "theme")).toBe("nord");
  expect(
    turn(state).filter(
      (write) => write.store === "session-config" && write.value === null,
    ),
  ).toEqual([]);
});

test("the last setting cleared leaves no session, and its readers are told", () => {
  const state = new SessionState();
  state.set(S1, "theme", "nord");
  turn(state);
  const before = state.latestRevision();
  state.clear(S1, "theme");
  expect(state.size()).toBe(0);
  expect(state.revision(S1)).toBe(0);
  expect(state.latestRevision()).toBeGreaterThan(before);
});
