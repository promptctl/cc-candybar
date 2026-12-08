// [LAW:effects-at-boundaries] The files of what a session has open in a
// session's directory: its menu visits and its open edit, each read by the
// parse the wire reads it with, so a file this build cannot read is dropped
// as every unreadable session file is.

import { SESSION_FILES } from "./foundations/session-files";
import type { SessionFileKind } from "./foundations/stored-file";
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
import { readOr, type Read } from "../renderer-interface/wire-read";
import { kept } from "./foundations/stored-file";
import type { Asked } from "../utils/outcome";

// [LAW:one-type-per-behavior] A kind whose file holds one value of a wire
// type, checked past its shape by `checked`.
function wireKind<V>(
  name: string,
  file: string,
  read: Read<V>,
  checked: (value: V) => Asked<V>,
): SessionFileKind<V> {
  return {
    name,
    file,
    record: (value) => value,
    parse: (value) =>
      readOr(
        (raw) => {
          const parsed = checked(read(raw));
          return parsed.kind === "ok" ? kept(parsed.value, []) : parsed;
        },
        value,
        (unread) => ({ kind: "failed", reason: unread.message }),
      ),
  };
}

// Back's steps are a convenience a kill inside the debounce can cost, as a
// pick's change can, so the file is written behind.
export const NAVIGATION_FILE: SessionFileKind<StoredNavigation> = wireKind(
  "navigation",
  SESSION_FILES.navigation,
  readStoredNavigation,
  storedNavigation,
);

// An edit's unsaved changes are written behind too: what reaches its file
// is what a renderer that starts takes up.
export const EDIT_FILE: SessionFileKind<StoredEdit> = wireKind(
  "edit",
  SESSION_FILES.edit,
  readStoredEdit,
  storedEdit,
);
