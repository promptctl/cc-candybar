// [LAW:effects-at-boundaries] The settings history's file in a session's
// directory: its load, checked shape by shape.

import { SESSION_FILES } from "./foundations/session-files";
import type { SessionFileKind } from "./foundations/stored-file";
import {
  type SessionHistory,
  parseSessionHistory,
  withoutRetiredChanges,
} from "../renderer-interface/history-storage";

// [LAW:parse-dont-validate] A session's history, parsed and stripped of the
// changes to keys this build has no setting for. Each step is the undo of a
// config edit that has already landed, so its storage writes at once: a write
// behind would lose the step to a kill inside its window.
export const HISTORY_FILE: SessionFileKind<SessionHistory> = {
  name: "settings-history",
  file: SESSION_FILES.history,
  record: (history) => history,
  parse: (value) => {
    const parsed = parseSessionHistory(value);
    return parsed.kind === "failed"
      ? parsed
      : withoutRetiredChanges(parsed.value);
  },
};
