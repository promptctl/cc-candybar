// [LAW:single-enforcer] All hookData schema validation flows through
// validateHookData. One trust boundary, one check.
//
// [LAW:dataflow-not-control-flow] Every check runs unconditionally against the
// sending agent's hook schema. Results accumulate into a ValidationReport —
// callers decide what to do with them.

import type { RenderHookData } from "./claude";

// What the validator reads of an agent's hook profile.
export interface HookSchema {
  readonly knownTopLevelFields: ReadonlySet<string>;
}

export interface ValidationReport {
  // Required fields that were absent or had wrong types.
  missingRequired: string[];
  typeMismatches: Array<{ path: string; expected: string; got: string }>;
  // Top-level keys not in the known schema — upstream may have added new fields.
  unknownTopLevelFields: string[];
}

// Required fields: [dot-separated path, expected typeof result]
// "object" means non-null, non-array object. Checked in declaration order.
const REQUIRED_COMMON_FIELDS: Array<
  [string, "string" | "number" | "boolean" | "object"]
> = [
  ["session_id", "string"],
  ["transcript_path", "string"],
  ["cwd", "string"],
  ["workspace", "object"],
  ["workspace.project_dir", "string"],
];

const REQUIRED_MODEL_FIELDS: Array<
  [string, "string" | "number" | "boolean" | "object"]
> = [
  ["model", "object"],
  ["model.id", "string"],
  ["model.display_name", "string"],
];

// Optional fields: checked only when present, so their absence is legal but a
// present value of the wrong kind is the same type mismatch a required
// field's would be — past this border an optional field is either absent or
// exactly its declared kind.
const OPTIONAL_FIELDS: Array<[string, "string" | "string-list"]> = [
  ["workspace.current_dir", "string"],
  ["workspace.added_dirs", "string-list"],
];

/**
 * Validate raw hookData received over the wire against the matched agent's
 * declared hook profile (`AgentDefinition.hook`).
 *
 * Returns the data typed as RenderHookData alongside a ValidationReport.
 * Never throws — divergences are reported, not thrown. The daemon decides
 * how to surface them (the daemon's log warn/info).
 *
 * [LAW:no-defensive-null-guards] Validation at the trust boundary is correct.
 * Everywhere else in the codebase, hookData fields are used without guards
 * because this boundary guarantees their presence.
 */
export function validateHookData(
  raw: unknown,
  schema: HookSchema,
): {
  data: RenderHookData;
  report: ValidationReport;
} {
  const report: ValidationReport = {
    missingRequired: [],
    typeMismatches: [],
    unknownTopLevelFields: [],
  };

  const obj: Record<string, unknown> =
    raw !== null && typeof raw === "object" && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};

  // [LAW:types-are-the-program] `model: null` is a session with no model
  // chosen yet, which an agent may tick in; a model it names has both
  // strings.
  const requiredFields =
    obj.model === null
      ? REQUIRED_COMMON_FIELDS
      : [...REQUIRED_COMMON_FIELDS, ...REQUIRED_MODEL_FIELDS];

  for (const [path, expectedType] of requiredFields) {
    const value = resolvePath(obj, path);
    if (value === undefined || value === null) {
      report.missingRequired.push(path);
    } else {
      const got = kindOf(value);
      if (got !== expectedType) {
        report.typeMismatches.push({ path, expected: expectedType, got });
      }
    }
  }

  for (const [path, expectedType] of OPTIONAL_FIELDS) {
    const value = resolvePath(obj, path);
    const got = value === undefined ? expectedType : optionalKind(value);
    if (got !== expectedType) {
      report.typeMismatches.push({ path, expected: expectedType, got });
    }
  }

  for (const key of Object.keys(obj)) {
    if (!schema.knownTopLevelFields.has(key)) {
      report.unknownTopLevelFields.push(key);
    }
  }

  return { data: raw as RenderHookData, report };
}

// [LAW:parse-dont-validate] A value's kind in REQUIRED_FIELDS' vocabulary.
// A string counts only when well-formed: past this border, hook strings are
// safe to encode into paths and URLs (a lone surrogate would make
// encodeURIComponent throw inland), and their encodings are injective.
function kindOf(value: unknown): string {
  if (Array.isArray(value)) return "array";
  if (typeof value === "string" && !value.isWellFormed())
    return "ill-formed string";
  return typeof value;
}

// The "string-list" kind: an array every element of which is a well-formed
// string, else the value's ordinary kind.
function optionalKind(value: unknown): string {
  return Array.isArray(value) && value.every((v) => kindOf(v) === "string")
    ? "string-list"
    : kindOf(value);
}

function resolvePath(obj: Record<string, unknown>, dotPath: string): unknown {
  let cur: unknown = obj;
  for (const key of dotPath.split(".")) {
    if (
      cur === null ||
      cur === undefined ||
      typeof cur !== "object" ||
      Array.isArray(cur)
    ) {
      return undefined;
    }
    cur = (cur as Record<string, unknown>)[key];
  }
  return cur;
}
