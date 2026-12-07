// [LAW:one-source-of-truth] A session's config layer: the settings one session
// picks, kept as a config file's `globals` in the session's own directory, so
// a setting for one session is read, edited and watched as a setting for
// every session is. It is the top of the session's precedence: what it holds
// are the session's picks, above the active preset and every file beneath.
//
// It holds settings and nothing else. A segment, a variable or a layout would
// need a compile of its own for every session that had one, and compiles are
// shared because their memory is not there to spend per session.

import { applyChanges, type Change } from "./config-changes.js";
import {
  CONTROLLED_FIELDS,
  liftToFile,
  settingNameOf,
  wireKindOf,
  type ControlledField,
} from "./globals-fields.js";
import {
  JSON5_DIALECT,
  json5Text,
  nodeAt,
  parseDocument,
  textOf,
  Json5EditError,
} from "./json5-edit.js";
import { parseJson5Syntax } from "./loader/diagnostics.js";
import { isPlainObject } from "./loader/validate-core.js";
import { BOOLEAN_FALSE, BOOLEAN_TRUE } from "../themes/policy.js";

type FileValue = string | number | boolean;

// [LAW:one-source-of-truth] The field each session key's pick is written
// under in a config file, from the one table of settings.
const FIELD_OF_KEY: ReadonlyMap<string, ControlledField> = new Map(
  CONTROLLED_FIELDS.map((field) => [settingNameOf(field), field]),
);
const KEY_OF_FIELD: ReadonlyMap<string, string> = new Map(
  [...FIELD_OF_KEY].map(([key, field]) => [field, key]),
);

// The config field a session key's pick is a setting of, or undefined for a
// key that is no setting's (an open menu, a held error).
export const settingFieldOf = (key: string): ControlledField | undefined =>
  FIELD_OF_KEY.get(key);

// The value a pick is in a config file, or undefined for a pick no file can
// hold as its field's kind. Such a pick is held by the bar that made it and
// kept nowhere: a setting has one home, and this is not a value of it.
function fileValueOf(key: string, pick: string): FileValue | undefined {
  const field = FIELD_OF_KEY.get(key);
  if (field === undefined) return undefined;
  const lifted = liftToFile(field, pick);
  return "value" in lifted ? lifted.value : undefined;
}

// [LAW:parse-dont-validate] The pick a file's value is, or why it is none. A
// value of the field's kind is a pick whatever it names: one outside the
// field's domain is a stale pick, which the bar already knows how to say.
function pickOf(
  field: ControlledField,
  value: unknown,
): { readonly pick: string } | { readonly problem: string } {
  const kind = wireKindOf(field);
  if (typeof value !== kind)
    return { problem: `expects a ${kind}, got ${JSON.stringify(value)}` };
  const pick =
    typeof value === "boolean"
      ? value
        ? BOOLEAN_TRUE
        : BOOLEAN_FALSE
      : String(value);
  const back = liftToFile(field, pick);
  return "value" in back && back.value === value
    ? { pick }
    : { problem: "reason" in back ? back.reason : "is not a value it holds" };
}

// [LAW:types-are-the-program] A session's config layer as read: its text, the
// picks its settings are, by session key, what of it this build does not
// read, and whether a setting can be written into it. A text that does not
// parse, whose `globals` is no object, or that an edit cannot address has no
// place to write one.
export interface SessionConfig {
  readonly text: string | null;
  readonly picks: ReadonlyMap<string, string>;
  readonly problems: readonly string[];
  readonly editable: boolean;
}

export const NO_SESSION_CONFIG: SessionConfig = {
  text: null,
  picks: new Map(),
  problems: [],
  editable: true,
};

const unreadable = (text: string, problem: string): SessionConfig => ({
  text,
  picks: new Map(),
  problems: [problem],
  editable: false,
});

// [LAW:parse-dont-validate] The one read of a layer's text. What it calls
// editable, `sessionConfigWith` can write every setting into: the checks an
// edit would fail are made here, so no edit of a layer that read can.
export function readSessionConfig(text: string | null): SessionConfig {
  if (text === null) return NO_SESSION_CONFIG;
  const syntax = parseJson5Syntax(text);
  if (syntax.kind === "invalid") {
    const { message, line, col } = syntax.issue;
    return unreadable(
      text,
      line === undefined ? message : `${message} (line ${line}, column ${col})`,
    );
  }
  const doc = syntax.value;
  if (!isPlainObject(doc)) return unreadable(text, "is not an object");
  const globals = "globals" in doc ? doc.globals : {};
  if (!isPlainObject(globals))
    return unreadable(text, "`globals` is not an object");
  // What an edit refuses (a member held twice has no one place) is refused
  // here, by the edit's own parse.
  try {
    parseDocument(text);
  } catch (e) {
    if (!(e instanceof Json5EditError)) throw e;
    return unreadable(text, e.message);
  }
  const picks = new Map<string, string>();
  const problems = Object.keys(doc)
    .filter((key) => key !== "globals" && key !== "$schema")
    .map(
      (key) =>
        `\`${key}\` is not read: a session's config holds only \`globals\``,
    );
  for (const [field, value] of Object.entries(globals)) {
    const key = KEY_OF_FIELD.get(field);
    if (key === undefined) {
      problems.push(`\`globals.${field}\` is no setting a session can pick`);
      continue;
    }
    const read = pickOf(field as ControlledField, value);
    if ("pick" in read) picks.set(key, read.pick);
    else problems.push(`\`globals.${field}\` ${read.problem}`);
  }
  return { text, picks, problems, editable: true };
}

// [LAW:one-source-of-truth] The settings among a session's picks that its
// config layer holds: each a setting's key whose pick a file can hold.
export function settingPicksOf(
  values: ReadonlyMap<string, string>,
): ReadonlyMap<string, string> {
  return new Map(
    [...values].filter(([key, pick]) => fileValueOf(key, pick) !== undefined),
  );
}

const sameValue = (key: string, a: string, b: string): boolean =>
  fileValueOf(key, a) === fileValueOf(key, b);

// [LAW:one-source-of-truth] The config layer's text once it holds exactly
// `settings`: each one that moved spliced in place, so every other byte,
// comments included, stays as written, and a value the bar writes looks the
// same as one edited by hand. Null for a layer left holding nothing. The
// layer's own text when it already holds them, or cannot be written into.
export function sessionConfigWith(
  config: SessionConfig,
  settings: ReadonlyMap<string, string>,
): string | null {
  if (!config.editable) return config.text;
  const valueText = (key: string): string =>
    json5Text(fileValueOf(key, settings.get(key)!));
  const fieldOf = (key: string): string => FIELD_OF_KEY.get(key)!;
  const set = [...settings.keys()].filter((key) => {
    const held = config.picks.get(key);
    return held === undefined || !sameValue(key, held, settings.get(key)!);
  });
  const gone = [...config.picks.keys()].filter((key) => !settings.has(key));
  if (set.length === 0 && gone.length === 0) return config.text;
  const whole = (): Record<string, FileValue | undefined> =>
    Object.fromEntries(
      [...settings].map(([key, pick]) => [
        fieldOf(key),
        fileValueOf(key, pick),
      ]),
    );
  if (config.text === null)
    return settings.size === 0 ? null : `${json5Text({ globals: whole() })}\n`;
  const globals = nodeAt(parseDocument(config.text), ["globals"]);
  // What the document holds at a setting, whether or not it read as a pick:
  // a member the layer could not read is replaced by the pick written over it.
  const read = (key: string) => {
    const node = nodeAt(globals!, [fieldOf(key)]);
    return node === undefined
      ? undefined
      : { kind: "value" as const, text: textOf(config.text!, node) };
  };
  const changes: Change[] =
    globals === undefined
      ? [
          {
            op: "insert",
            at: ["globals"],
            text: json5Text(whole()),
            precedes: null,
          },
        ]
      : [
          ...gone.map(
            (key): Change => ({
              op: "remove",
              at: ["globals", fieldOf(key)],
              read: read(key)!,
            }),
          ),
          ...set.map((key): Change => {
            const at = ["globals", fieldOf(key)];
            const held = read(key);
            return held === undefined
              ? { op: "insert", at, text: valueText(key), precedes: null }
              : { op: "replace", at, text: valueText(key), read: held };
          }),
        ];
  const applied = applyChanges(config.text, changes, JSON5_DIALECT);
  // The reads are the text's own and the layer read as editable, so nothing
  // has moved under them and every address has one place.
  if (applied.kind !== "applied")
    throw new Error(
      `a session's config could not take its settings: ${applied.kind} at ${applied.at.join(".")}`,
    );
  return applied.text !== null && holdsNothing(applied.text)
    ? null
    : applied.text;
}

// [LAW:single-enforcer] A bar's write of a layer, landed on the layer's file
// as it stands: the settings the write moved, from the text it was written
// from to the text it wrote, are put into the file's own, so a setting
// someone else wrote there stays. The bar's is the later act, so its value
// for a setting it moved is the one kept. A file no setting can be written
// into is left as it is.
export function sessionConfigLanded(
  file: string | null,
  was: string | null,
  wrote: string | null,
): string | null {
  const before = readSessionConfig(was).picks;
  const after = readSessionConfig(wrote).picks;
  const on = readSessionConfig(file);
  const settings = new Map(on.picks);
  for (const key of before.keys()) if (!after.has(key)) settings.delete(key);
  for (const [key, pick] of after)
    if (before.get(key) !== pick) settings.set(key, pick);
  return sessionConfigWith(on, settings);
}

// A layer whose document holds no setting and nothing else is no layer.
function holdsNothing(text: string): boolean {
  const syntax = parseJson5Syntax(text);
  if (syntax.kind === "invalid" || !isPlainObject(syntax.value)) return false;
  const { globals, ...rest } = syntax.value;
  return (
    Object.keys(rest).length === 0 &&
    (globals === undefined ||
      (isPlainObject(globals) && Object.keys(globals).length === 0))
  );
}
