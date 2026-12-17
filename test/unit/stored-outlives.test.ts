// What of a renderer's stores outlives it: what its file keeps across a
// restart, and what a renderer hands the host, are one rule. So a file never
// holds what only one renderer reads, and a load that drops a key is reading
// what an older build wrote.

import { placementSettingKey } from "../../src/config/placement-identity";
import { SESSION_STATE_FILE } from "../../src/daemon/session-state-file";
import { SessionState } from "../../src/renderer/session-state";
import { SettingsHistory } from "../../src/renderer/settings-history";
import { sessionIdOf } from "../../src/daemon/foundations/session-id";
import {
  CLICK_ERROR_KEY,
  EDIT_MODE_KEY,
  PLACEMENT_DRAFT_NS,
} from "../../src/config/reserved-names";
import {
  EDIT_CONFIGURE_KEY,
  EDIT_MODE_ARRANGE,
} from "../../src/config/loader/edit-mode";
import { menuKeyOf } from "../helpers/menu-key";
import { NO_LAYERS } from "../helpers/history-step";

const S1 = sessionIdOf("s1");
const S2 = sessionIdOf("s2");

test("a session's picks load without each key this build reads nothing of, and name why", () => {
  const live = menuKeyOf("picker", "applyTheme");
  const parsed = SESSION_STATE_FILE.parse({
    [EDIT_MODE_KEY]: EDIT_MODE_ARRANGE,
    // Menu spellings no current derivation makes: a menu keyed by its
    // segment alone, and edit chrome's collapsed menu.
    "menus.picker.applyTheme": "applyTheme",
    "menus.edit_default_insertSeg": "x",
    // A record of a failed click no build wrote.
    [CLICK_ERROR_KEY]: "x",
    // The session-wide speed an older build's 🎨 look picked.
    animationSpeed: "5x",
    transitions: "true",
    [live]: "applyTheme",
    theme: "nord",
  });
  expect(parsed).toEqual({
    kind: "ok",
    value: {
      value: { [live]: "applyTheme", theme: "nord" },
      dropped: [
        {
          part: EDIT_MODE_KEY,
          why: "edit mode's keys are an open edit's, never the session's picks",
        },
        {
          part: "menus.picker.applyTheme",
          why: "no menu is keyed that way in this build",
        },
        {
          part: "menus.edit_default_insertSeg",
          why: "no menu is keyed that way in this build",
        },
        {
          part: CLICK_ERROR_KEY,
          why: "not a record of a failed click this build reads",
        },
        {
          part: "animationSpeed",
          why: `the session-wide "animationSpeed" was replaced by each renderer's own speed`,
        },
        {
          part: "transitions",
          why: `the session-wide "transitions" was replaced by each renderer's own transitions`,
        },
      ],
    },
  });
});

test("a session holding only what this build reads nothing of takes no slot", () => {
  expect(
    SESSION_STATE_FILE.parse({ [EDIT_CONFIGURE_KEY]: "default:clock" }),
  ).toEqual({
    kind: "failed",
    reason: `holds only picks this build reads nothing of: ${EDIT_CONFIGURE_KEY} (edit mode's keys are an open edit's, never the session's picks)`,
  });
});

// [LAW:single-enforcer] The renderer hands the host what a load would keep,
// so an edit opened and closed leaves no key for the next load to drop.
test("a session's picks reach the host without edit mode's own, and one holding only those is gone", () => {
  const state = new SessionState();
  state.take(S1, null, null);
  state.take(S2, null, null);
  state.set(S1, "theme", "nord");
  state.set(S1, EDIT_MODE_KEY, "closed");
  state.set(S1, "candybar.menu", "open");
  state.set(S2, EDIT_CONFIGURE_KEY, "default:clock");
  expect(state.drain()).toEqual([
    {
      kind: "put",
      store: "session-state",
      key: S1,
      value: { "candybar.menu": "open" },
    },
    { kind: "put", store: "session-state", key: S2, value: null },
  ]);
  // The setting is the config layer's, and nowhere else.
  expect(state.drainConfigs()).toEqual([
    {
      kind: "put",
      store: "session-config",
      key: S1,
      value: '{\n  globals: {\n    palette: "nord",\n  },\n}\n',
      was: null,
    },
  ]);
});

test("history retains an identified placement setting and ignores obsolete draft keys", () => {
  const store = new SessionState();
  store.take(S1, null, null);
  store.take(S2, null, null);
  const history = new SettingsHistory(store);
  const draft = `${PLACEMENT_DRAFT_NS}default.clock.format`;
  const both = history.begin(NO_LAYERS);
  both.sessionState.set(S1, "theme", "nord");
  const key = placementSettingKey({ id: "clock", segment: "clock" }, "format");
  both.sessionState.set(S1, key, "24h");
  both.commit();
  const only = history.begin(NO_LAYERS);
  only.sessionState.set(S2, draft, "12h");
  only.commit();
  expect(history.drain()).toEqual([
    {
      kind: "put",
      store: "settings-history",
      key: S1,
      value: {
        past: [
          [
            { kind: "session", key: "theme", before: null, after: "nord" },
            { kind: "session", key, before: null, after: "24h" },
          ],
        ],
        future: [],
      },
    },
  ]);
});
