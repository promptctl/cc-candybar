// [LAW:effects-at-boundaries] The settings history's file in a session's
// directory: its load, checked shape by shape.

import { SESSION_FILES } from "./foundations/session-files";
import type { SessionFileKind } from "./foundations/stored-file";
import {
  type SessionHistory,
  withoutRetiredChanges,
} from "../renderer-interface/history-storage";
import { readSessionHistory } from "../renderer-interface/wire-parse.generated";
import { WireUnread } from "../renderer-interface/wire-read";

// [LAW:parse-dont-validate] A session's history, read by the parse the wire
// reads it with, then stripped of the changes to keys this build has no
// setting for. [LAW:single-enforcer] One parse of the type, generated from
// it, so the file cannot accept a shape the type does not have: a step this
// build cannot read, an earlier build's included, refuses the file, which is
// dropped as every unreadable session file is. Each step is the undo of a
// config edit that has already landed, so its storage writes at once: a
// write behind would lose the step to a kill inside its window.
export const HISTORY_FILE: SessionFileKind<SessionHistory> = {
  name: "settings-history",
  file: SESSION_FILES.history,
  record: (history) => history,
  parse: (value) => {
    let history: SessionHistory;
    try {
      history = readSessionHistory(value);
    } catch (thrown) {
      if (!(thrown instanceof WireUnread)) throw thrown;
      return { kind: "failed", reason: thrown.message };
    }
    return withoutRetiredChanges(history);
  },
};
