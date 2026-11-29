// [LAW:effects-at-boundaries] The settings history's file, as a former
// profile left it: its load, checked shape by shape.

import type { SessionFileKind } from "./session-state-file";
import {
  type SessionHistory,
  parseSessionHistory,
  withoutRetiredChanges,
} from "../renderer-interface/history-storage";

// [LAW:parse-dont-validate] The history file's sessions: each history parsed
// and stripped of the changes to keys this build has no setting for.
export const HISTORY_FILE: Pick<SessionFileKind<SessionHistory>, "parse"> = {
  parse: (value) => {
    const parsed = parseSessionHistory(value);
    return parsed.kind === "failed"
      ? parsed
      : withoutRetiredChanges(parsed.value);
  },
};
