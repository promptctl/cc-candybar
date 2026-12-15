// [LAW:single-enforcer] One home for config-error reporting: the public issue/
// error types, the best-effort source-line lookup every validator calls, the
// human-readable formatter ConfigError renders, and the advisory that names
// what the config-file editor would refuse. Changes here are display/source-
// mapping changes; the schema validators never touch this file.

import JSON5 from "json5";
import { aboutSubject, type About } from "../about.js";
import {
  entryOf,
  HOLDS_NO_VALUE,
  holdsNoValue,
  Json5EditError,
  parseDocument,
  type Node,
} from "../json5-edit.js";

// ─── Public types ────────────────────────────────────────────────────────────

export interface ConfigIssue {
  /** Dotted logical path inside the config (e.g., "variables.foo.cache"). */
  readonly path: string;
  /** Short, actionable description of the problem. */
  readonly message: string;
  /** Source line (1-based). For semantic errors, best-effort from the path. */
  readonly line?: number;
  /** Source column (1-based). Present only for parse errors. */
  readonly col?: number;
}

export type Json5Syntax =
  | { readonly kind: "parsed"; readonly value: unknown }
  | { readonly kind: "invalid"; readonly issue: ConfigIssue };

// [LAW:single-enforcer] Discovery examines includes and the loader
// validates the document with the same JSON5 syntax and source positions.
// A text that holds no value is refused by the editor's own rule, so the two
// never disagree on what an empty file is.
export function parseJson5Syntax(source: string): Json5Syntax {
  if (holdsNoValue(source))
    return { kind: "invalid", issue: { path: "", message: HOLDS_NO_VALUE } };
  try {
    return { kind: "parsed", value: JSON5.parse(source) };
  } catch (e) {
    const error = e as Error & { lineNumber?: number; columnNumber?: number };
    return {
      kind: "invalid",
      issue: {
        path: "",
        message: `JSON5 syntax error: ${error.message}`,
        line: error.lineNumber,
        col: error.columnNumber,
      },
    };
  }
}

// [LAW:types-are-the-program] What a load's advisory is about, one row per
// producer: the producer's tag leads, so two producers can never name one
// subject, and what follows is what that producer knows and its words do not
// keep (a line moves when another is fixed, a list of trees shrinks).
export type LoadSubject =
  | readonly ["editability", file: string]
  | readonly ["payload-declaration", file: string, variable: string]
  | readonly ["variable-declaration", variable: string]
  | readonly ["dropped-plugin", path: string]
  | readonly ["plugin-folder", path: string]
  | readonly ["checkout"]
  | readonly ["config-collision"]
  | readonly ["config-resolution"]
  | readonly ["repository-answers"]
  | readonly ["repository-identity", dir: string]
  | readonly [
      "insert",
      file: string,
      seg: string,
      id: string | null,
      relation: "before" | "after",
      anchor: string,
      cause: string,
    ];

// An advisory a load earned: its words, and what it is about. The subject
// stays typed until the bar lists the advisory, which names it by `loadAbout`,
// so one stays the same message while its words change, and two about other
// things are two messages.
export interface Advisory {
  readonly subject: LoadSubject;
  readonly message: string;
}

export const advisory = (subject: LoadSubject, message: string): Advisory => ({
  subject,
  message,
});

// [LAW:single-enforcer] The one derivation of what a load's advisory is about:
// its subject, whatever its words. The tuple's JSON is a key no two subjects
// share, since each leads with its producer's tag.
export const loadAbout = (subject: LoadSubject): About<"load"> =>
  aboutSubject("load", JSON.stringify(subject));

export class ConfigError extends Error {
  readonly file: string;
  readonly issues: readonly ConfigIssue[];
  /** Advisories the file earned before it failed — reported beside the error. */
  readonly warnings: readonly Advisory[];

  constructor(
    file: string,
    issues: readonly ConfigIssue[],
    warnings: readonly Advisory[] = [],
  ) {
    super(formatIssues(file, issues));
    this.name = "ConfigError";
    this.file = file;
    this.issues = issues;
    this.warnings = warnings;
  }
}

// [LAW:types-are-the-program] One file's dropped placements, and the prompt a
// click on its ⚠ copies: pasted into Claude, it names the file to edit and
// carries the error, whose plugin placements name the file that won and what
// it declares, so the fix needs nothing the prompt does not hold.
export class DroppedFileError extends ConfigError {
  readonly prompt: string;

  constructor(file: string, issues: readonly ConfigIssue[]) {
    super(file, issues);
    this.name = "DroppedFileError";
    this.prompt = [
      "Fix my cc-candybar statusline config. It places segments that do not exist, so those cells are not drawn.",
      `Config file to edit: ${file}`,
      this.message,
      "For each placement: rename it to a segment the error lists as declared (if it names a plugin file, read that file to confirm), or remove the placement. Edit only the config file; do not change any plugin file.",
    ].join("\n\n");
  }
}

// [LAW:types-are-the-program] A file of the chain that does not load, and the
// prompt a click on its ⚠ copies. `file` is the file left out, and `cause`
// what refused it. A file that loads on its own but not beside the files the
// bar draws is refused by validating them together, reported against the top
// of them, so its message says so before naming that file.
export class BrokenFileError extends ConfigError {
  readonly prompt: string;

  constructor(file: string, cause: ConfigError) {
    super(file, cause.issues);
    this.name = "BrokenFileError";
    this.message =
      cause.file === file
        ? cause.message
        : `${file} does not load beside the files the bar draws — ${cause.message}`;
    this.prompt = [
      "Fix my cc-candybar statusline config. One of its files does not load.",
      `Config file to fix: ${file}`,
      this.message,
      "Make this file load without changing any other config file.",
    ].join("\n\n");
  }
}

// ─── Best-effort source-line lookup ──────────────────────────────────────────

// Walk source forward, finding each path component as a JSON5 key in turn.
// JSON5 keys are unquoted identifiers (`foo:`), double-quoted strings, or
// single-quoted strings. Numeric path parts (e.g., layout indices) are
// skipped — they point inside arrays where line lookup is less useful.
//
// This is "good enough" navigation, not a guarantee. Returns undefined if a
// path part can't be located — the caller falls back to the logical path.
export function findKeyLine(
  source: string,
  pathParts: readonly string[],
): number | undefined {
  return keyLocator(source)(pathParts);
}

// findKeyLine over one source, for a caller that looks up several paths in
// it: the document is parsed at most once, and only if a path needs it.
export function keyLocator(
  source: string,
): (pathParts: readonly string[]) => number | undefined {
  let parsed: { readonly node: Node | undefined } | undefined;
  const document = (): Node | undefined => {
    parsed ??= { node: parseOrUndefined(source) };
    return parsed.node;
  };
  return (pathParts) => keyLine(source, document, pathParts);
}

function parseOrUndefined(source: string): Node | undefined {
  try {
    return parseDocument(source);
  } catch (e) {
    if (e instanceof Json5EditError) return undefined;
    throw e;
  }
}

function keyLine(
  source: string,
  document: () => Node | undefined,
  pathParts: readonly string[],
): number | undefined {
  // [LAW:single-enforcer] A path through an array (`insert.1.seg`) is placed
  // by the config editor's own document model, which knows where element 1
  // starts; the key scanner below cannot count elements.
  const indexed = pathParts.some((p) => /^\d+$/.test(p))
    ? elementPathLine(source, document(), pathParts)
    : undefined;
  if (indexed !== undefined) return indexed;
  let cursor = 0;
  let foundCursor: number | undefined;
  for (const part of pathParts) {
    if (part === "" || /^\d+$/.test(part)) continue;
    const found = findKeyOccurrence(source, cursor, part);
    if (found === -1) {
      return foundCursor !== undefined
        ? lineFromOffset(source, foundCursor)
        : undefined;
    }
    cursor = found;
    foundCursor = found;
  }
  return foundCursor !== undefined
    ? lineFromOffset(source, foundCursor)
    : undefined;
}

// The line of the deepest node the path reaches through the parsed document,
// or undefined when the path indexes no array on the way there (the key
// scanner places that), the document does not parse, or its first step is
// absent. A numeric part indexes an array only where the node is one; on an
// object it is a key like any other (`themeDefaults: { "16": … }`).
function elementPathLine(
  source: string,
  document: Node | undefined,
  pathParts: readonly string[],
): number | undefined {
  if (document === undefined) return undefined;
  let node = document;
  let reached: Node | undefined;
  let indexed = false;
  for (const part of pathParts) {
    const element = node.kind === "array" && /^\d+$/.test(part);
    const next: Node | undefined =
      node.kind === "array"
        ? element
          ? node.elements[Number(part)]
          : undefined
        : entryOf(node, part)?.value;
    if (next === undefined) break;
    indexed ||= element;
    node = next;
    reached = next;
  }
  return reached === undefined || !indexed
    ? undefined
    : lineFromOffset(source, reached.span.start);
}

function findKeyOccurrence(source: string, from: number, key: string): number {
  // Match `<key>:` or `"<key>":` or `'<key>':` — any whitespace before the colon
  // is allowed by JSON5. Escape regex specials in key.
  const escaped = key.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");
  const re = new RegExp(`(?:["']${escaped}["']|\\b${escaped}\\b)\\s*:`, "g");
  re.lastIndex = from;
  const m = re.exec(source);
  return m ? m.index : -1;
}

function lineFromOffset(source: string, offset: number): number {
  let line = 1;
  for (let i = 0; i < offset && i < source.length; i++) {
    if (source.charCodeAt(i) === 0x0a) line++;
  }
  return line;
}

// ─── Editability advisory ────────────────────────────────────────────────────

/**
 * The advisory a config file earns when the settings menu could not edit it:
 * JSON5.parse tolerates a duplicate object key (the last one wins), while the
 * config-file editor refuses to splice a document whose meaning is ambiguous
 * (brandon-config-16g). Without this, a copy-paste duplicate surfaces first
 * as a durable-click failure, far from the line that caused it. Returns the
 * warning naming the file, the line, and the editor's own reason — or null
 * when the editor accepts the document.
 *
 * [LAW:single-enforcer] The editor's span scanner IS the detector: this runs
 * `parseDocument` over the source and reports its refusal. There is no second
 * duplicate-key scan to drift from the one a click hits, and any OTHER
 * document the editor would refuse (a scanner/JSON5 disagreement) is named
 * here for the same reason — early, on the bar, before any click.
 */
export function editabilityNotice(
  filePath: string,
  source: string,
): Advisory | null {
  try {
    parseDocument(source);
    return null;
  } catch (e) {
    if (!(e instanceof Json5EditError)) throw e;
    return advisory(
      ["editability", filePath],
      `${filePath}:${lineFromOffset(source, e.offset)}: ${e.reason} — the settings menu cannot edit this file until it is fixed`,
    );
  }
}

// ─── Error formatting ────────────────────────────────────────────────────────

function formatIssues(file: string, issues: readonly ConfigIssue[]): string {
  if (issues.length === 0) return `${file}: invalid config (no details)`;
  const lines: string[] = [
    `Invalid config in ${file} (${issues.length} issue${issues.length === 1 ? "" : "s"}):`,
  ];
  for (const issue of issues) {
    const locParts: string[] = [];
    if (issue.line !== undefined) {
      locParts.push(
        `line ${issue.line}${issue.col !== undefined ? `:${issue.col}` : ""}`,
      );
    }
    if (issue.path) locParts.push(issue.path);
    const loc = locParts.length > 0 ? `[${locParts.join(" • ")}] ` : "";
    lines.push(`  ${loc}${issue.message}`);
  }
  return lines.join("\n");
}
