// [LAW:verifiable-goals] A session's settings are its config layer's: a pick
// of one is written there and nowhere else, what the layer's file says
// replaces them, and a session that continues another starts from a copy.

import { SessionState } from "../../src/renderer/session-state";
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
  expect(state.drainConfigs()).toEqual([]);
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

test("a layer that cannot be read decides nothing, says so, and is not written over", () => {
  const state = new SessionState();
  state.set(S1, "theme", "nord");
  turn(state);
  state.configured(S1, "{ globals: ");
  expect(state.get(S1, "theme")).toBe("nord");
  expect(state.configProblems(S1)).toEqual([
    expect.stringContaining("JSON5 syntax error"),
  ]);
  state.set(S1, "theme", "dracula");
  // The pick is kept with the session's other state while the layer has no
  // place for it.
  expect(turn(state)).toEqual([
    {
      kind: "put",
      store: "session-state",
      key: S1,
      value: { theme: "dracula" },
    },
  ]);
  // The file mended: it is the store of the settings again.
  state.configured(S1, `{ globals: { palette: "nord" } }`);
  expect(state.get(S1, "theme")).toBe("nord");
  expect(state.configProblems(S1)).toEqual([]);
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
    undefined,
    {
      [S1]: `{ globals: { padding: 3 } }`,
      [S2]: `{ globals: { palette: "nord" } }`,
    },
  );
  expect(state.get(S1, "padding")).toBe("3");
  expect(state.get(S1, "theme")).toBeNull();
  expect(state.get(S1, MENU)).toBe("open");
  expect(state.get(S2, "theme")).toBe("nord");
  expect(turn(state)).toEqual([]);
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
  state.continued(S1, S2);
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
  state.continued(S1, S2);
  expect(state.get(S2, "theme")).toBe("dracula");
});
