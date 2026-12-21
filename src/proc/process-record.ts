// A file that names a process by its identity (pid and kernel start time):
// a daemon's socket lease, a feeder's lease, a feeder's registration and the
// starts it holds. This is the one reader of such a file, so every holder of
// one tells "no file" from "a file that names no process" the same way.

import fs from "node:fs";

import type { ProcessIdentity } from "./process-fingerprint.js";

// [LAW:types-are-the-program] What a read found. `named` carries the whole
// parsed record, so a holder that keeps more beside the identity (a lease's
// state, a daemon's version) parses its own fields from it. `startTime` is
// null in a record an older release wrote without one, which sameProcess
// finds incomparable.
export type ProcessRecordRead =
  | { readonly kind: "absent" }
  | { readonly kind: "failed"; readonly detail: string }
  | { readonly kind: "malformed"; readonly detail: string }
  | ({
      readonly kind: "named";
      readonly record: Readonly<Record<string, unknown>>;
    } & ProcessIdentity);

// [LAW:parse-dont-validate][LAW:no-silent-failure] Every way the file can
// fail to name a process says why: a read that failed (`failed`), which says
// nothing about what the file holds, or contents that name no process
// (`malformed`). Only no file at all is `absent`.
export function readProcessRecord(file: string): ProcessRecordRead {
  let raw: string;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return { kind: "absent" };
    return { kind: "failed", detail: `read failed: ${(e as Error).message}` };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    return { kind: "malformed", detail: `bad JSON: ${(e as Error).message}` };
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
    return {
      kind: "malformed",
      detail: `not a record (got ${JSON.stringify(parsed)})`,
    };
  const record = parsed as Record<string, unknown>;
  const pid = record.pid;
  if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 0) {
    return {
      kind: "malformed",
      detail: `no valid pid (got ${JSON.stringify(pid)})`,
    };
  }
  // A present start time must be a string; absent or null is a record an
  // older release wrote without one. A present non-string is malformed,
  // never coerced into a fingerprint.
  const startTime = record.startTime;
  if (
    startTime !== undefined &&
    startTime !== null &&
    typeof startTime !== "string"
  ) {
    return {
      kind: "malformed",
      detail: `invalid startTime (got ${JSON.stringify(startTime)})`,
    };
  }
  return { kind: "named", record, pid, startTime: startTime ?? null };
}
