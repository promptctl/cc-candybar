// A session's open edit: the renderer's edit writes it, and the host's file
// in the session's directory keeps it, read by the parse the wire reads it
// with, so a renderer that starts takes the edit up where it stood.

import type { RenderOrigin } from "../config-hint";
import { layerAtPath, type ConfigSnapshot } from "../config/config-snapshot";
import type { Asked } from "../utils/outcome";
import { kept, type Kept } from "../daemon/foundations/stored-file";
import { decodedHistory, type SessionHistory } from "./history-storage";
import { storedNavigation, type StoredNavigation } from "./navigation-storage";

// A session key the edit wrote, null for one it cleared.
export interface EditWrite {
  // Absent in drafts saved before session conflict checks.
  readonly before?: string | null;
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

// Older private-wire readers accept only these two fields in each write.
export function legacyEdit(edit: StoredEdit): StoredEdit {
  return {
    ...edit,
    writes: edit.writes.map(({ key, value }) => ({ key, value })),
  };
}

// [LAW:parse-dont-validate] What the shape cannot say. The unsaved work must
// be what a save can write, unambiguously: each file a layer of the config it
// pinned, and each file and key written once, else the edit is refused. Its
// own undo and Back steps are conveniences: a part of them that does not read
// (a setting text that does not decode, Back steps no renderer could have
// left) is dropped, named, and the work is kept.
export function storedEdit(edit: StoredEdit): Asked<Kept<StoredEdit>> {
  const stray = edit.files.find(
    ({ path }) => layerAtPath(edit.base.chain, path) === undefined,
  );
  if (stray !== undefined)
    return {
      kind: "failed",
      reason: `writes ${JSON.stringify(stray.path)}, which is no layer of the config it pinned`,
    };
  const twice =
    repeated(edit.files.map(({ path }) => path)) ??
    repeated(edit.writes.map(({ key }) => key));
  if (twice !== undefined)
    return {
      kind: "failed",
      reason: `writes ${JSON.stringify(twice)} twice, so what a save would write is unknown`,
    };
  const history = decodedHistory(edit.history);
  const navigation =
    edit.navigation === null ? null : storedNavigation(edit.navigation);
  return kept(
    {
      ...edit,
      history: history.kind === "ok" ? history.value : { past: [], future: [] },
      navigation: navigation?.kind === "ok" ? navigation.value : null,
    },
    [
      ...(history.kind === "failed"
        ? [{ part: "history", why: history.reason }]
        : []),
      ...(navigation?.kind === "failed"
        ? [{ part: "navigation", why: navigation.reason }]
        : []),
    ],
  );
}

// The first name a list holds twice, if any.
function repeated(names: readonly string[]): string | undefined {
  const seen = new Set<string>();
  return names.find((name) => {
    if (seen.has(name)) return true;
    seen.add(name);
    return false;
  });
}
