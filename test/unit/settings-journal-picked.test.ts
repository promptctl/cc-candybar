// [LAW:verifiable-goals] A click reads its own writes: the settings a session
// picks, read through the click's journal, are the store's with the click's
// own writes laid over them, before any of it lands — so a later effect of the
// same click (a revert behind a `do`'s head) sees what the earlier ones did.

import { SessionState } from "../../src/renderer/session-state";
import { SettingsHistory } from "../../src/renderer/settings-history";
import { sessionIdOf } from "../../src/daemon/foundations/session-id";
import { NO_LAYERS } from "../helpers/history-step";

const A = sessionIdOf("a");

test("a click's journal reads the picks it set and cleared before they land", () => {
  const sessionState = new SessionState();
  sessionState.take(A, null, null);
  sessionState.setBatch(A, [
    { key: "theme", value: "nord" },
    { key: "padding", value: "2" },
  ]);
  const journal = new SettingsHistory(sessionState).begin(NO_LAYERS);
  journal.sessionState.set(A, "style", "dim");
  journal.sessionState.clear(A, "padding");
  // A menu's state is no setting, so it is never picked.
  journal.sessionState.set(A, "candybar.menu", "open");
  expect([...journal.sessionState.picked(A)].sort()).toEqual([
    "style",
    "theme",
  ]);
  expect([...sessionState.picked(A)].sort()).toEqual(["padding", "theme"]);
});
