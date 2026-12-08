// [LAW:effects-at-boundaries] The files of what a session has open in a
// session's directory: its menu visits and its open edit, each read by the
// parse the wire reads it with, so a file this build cannot read is dropped
// as every unreadable session file is.

import { SESSION_FILES } from "./foundations/session-files";
import {
  kept,
  wireKind,
  type Kept,
  type SessionFileKind,
} from "./foundations/stored-file";
import {
  storedNavigation,
  type StoredNavigation,
} from "../renderer-interface/navigation-storage";
import {
  storedEdit,
  type StoredEdit,
} from "../renderer-interface/edit-storage";
import {
  readStoredEdit,
  readStoredNavigation,
} from "../renderer-interface/wire-parse.generated";
import type { Asked } from "../utils/outcome";

// What a check that keeps a value whole or refuses it keeps of it.
const whole = <V>(checked: Asked<V>): Asked<Kept<V>> =>
  checked.kind === "ok" ? kept(checked.value) : checked;

// Back's steps are a convenience a kill inside the debounce can cost, as a
// pick's change can, so the file is written behind.
export const NAVIGATION_FILE: SessionFileKind<StoredNavigation> = wireKind(
  "navigation",
  SESSION_FILES.navigation,
  readStoredNavigation,
  (value) => whole(storedNavigation(value)),
);

// An edit's unsaved changes: what reaches its file is what a renderer that
// starts takes up. Its storage writes at once, as the settings history's
// does: its file texts are the person's unsaved work, and a write behind
// would lose the last change to a kill inside its window.
export const EDIT_FILE: SessionFileKind<StoredEdit> = wireKind(
  "edit",
  SESSION_FILES.edit,
  readStoredEdit,
  storedEdit,
);
