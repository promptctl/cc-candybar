import type { PanelRun } from "../render/picture.js";
import type { Part } from "../render/part.js";
// [LAW:parse-dont-validate] The panel wire carries run identities as text.
// Restore the same fitted occurrences that the native WebKit view uses.
export function placement({ body, left, right }: PanelRun): Part | undefined {
  if (body !== undefined) return { kind: "body", key: body };
  if (left !== undefined) return { kind: "join", left, right };
  if (right !== undefined) return { kind: "join", right };
  return undefined;
}
