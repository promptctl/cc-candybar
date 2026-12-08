// A session's open edit: the renderer's edit writes it, and the host's file
// in the session's directory keeps it, read by the parse the wire reads it
// with, so a renderer that starts takes the edit up where it stood.

import type { RenderOrigin } from "../config-hint";
import { layerAtPath, type ConfigSnapshot } from "../config/config-snapshot";
import type { Asked } from "../utils/outcome";
import { decodedHistory, type SessionHistory } from "./history-storage";
import { storedNavigation, type StoredNavigation } from "./navigation-storage";

// A session key the edit wrote, null for one it cleared.
export interface EditWrite {
  readonly key: string;
  readonly value: string | null;
}

// A layer's file as the edit left it, null for one it deleted.
export interface EditFile {
  readonly path: string;
  readonly text: string | null;
}

// [LAW:one-source-of-truth] Everything an open edit holds that nothing else
// can give back: the origin it edits, the config it pinned as it opened,
// the session writes and file texts it made since, and its own undo and Back
// steps, which end with it. The config the host offers later is no part of
// it: every offer reaches the edit as it reaches the bar.
export interface StoredEdit {
  readonly origin: RenderOrigin;
  readonly base: ConfigSnapshot;
  readonly writes: readonly EditWrite[];
  readonly files: readonly EditFile[];
  readonly history: SessionHistory;
  readonly navigation: StoredNavigation | null;
}

// [LAW:parse-dont-validate] What the shape cannot say: each file it wrote is
// a layer of the config it pinned, which is all a save can write, each
// setting text an undo step carries decodes, and the Back steps stand as any
// session's do.
export function storedEdit(edit: StoredEdit): Asked<StoredEdit> {
  const stray = edit.files.find(
    ({ path }) => layerAtPath(edit.base.chain, path) === undefined,
  );
  if (stray !== undefined)
    return {
      kind: "failed",
      reason: `writes ${JSON.stringify(stray.path)}, which is no layer of the config it pinned`,
    };
  const history = decodedHistory(edit.history);
  if (history.kind === "failed")
    return { kind: "failed", reason: `history ${history.reason}` };
  const navigation =
    edit.navigation === null ? null : storedNavigation(edit.navigation);
  return navigation?.kind === "failed"
    ? { kind: "failed", reason: `navigation ${navigation.reason}` }
    : { kind: "ok", value: edit };
}
