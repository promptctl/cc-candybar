// [LAW:one-source-of-truth] A session's config layer: the settings one session
// picks, kept as a config file's `globals` and per-segment `placements` (by
// address, as every config file holds them) in the session's own directory, so
// a setting for one session is read, edited and watched as a setting for
// every session is. It is the top of the session's precedence: what it holds
// are the session's picks, above the active preset and every file beneath.
//
// It holds settings and nothing else. A segment, a variable or a layout would
// need a compile of its own for every session that had one, and compiles are
// shared because their memory is not there to spend per session.

import {
  isPlacementSetting,
  placementSettingKey,
  placementSettingOfKey,
  presetSettingOfKey,
} from "./placement-identity.js";
import {
  CONTROLLED_FIELDS,
  liftToFile,
  settingNameOf,
  wireKindOf,
  type ControlledField,
} from "./globals-fields.js";
import {
  deleteValue,
  setValue,
  JSON5_DIALECT,
  json5Text,
  parseDocument,
  Json5EditError,
  type Path,
} from "./json5-edit.js";
import { parseJson5Syntax } from "./loader/diagnostics.js";
import { retiredSharedPick } from "./session-key.js";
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
// hold as its field's kind.
function fileValueOf(key: string, pick: string): FileValue | undefined {
  const field = FIELD_OF_KEY.get(key);
  if (field === undefined) return isPlacementSetting(key) ? pick : undefined;
  const lifted = liftToFile(field, pick);
  return "value" in lifted ? lifted.value : undefined;
}

// [LAW:parse-dont-validate] Picks of settings a config layer can hold: each
// key a setting's, each pick a value of its field's kind. Only
// `settingPicksOf` and the layer's own read make one, so what is written
// into a layer is never a key or a value it has no place for.
declare const SETTINGS: unique symbol;
export type SettingPicks = ReadonlyMap<string, string> & {
  readonly [SETTINGS]: true;
};
const NO_SETTINGS = new Map<string, string>() as unknown as SettingPicks;

// [LAW:no-silent-failure] Why a layer has no place for a setting's pick, or
// null for one it holds (and for a key that is no setting's).
export function refusedPick(key: string, pick: string): string | null {
  const field = FIELD_OF_KEY.get(key);
  if (field === undefined) return null;
  const lifted = liftToFile(field, pick);
  return "reason" in lifted
    ? `${JSON.stringify(pick)} is not a valid value for ${key} in a session configuration: ${lifted.reason}`
    : null;
}

// The settings among `picks`, less each a layer has no place for.
export function settingPicksOf(
  picks: Iterable<readonly [string, string]>,
): SettingPicks {
  return new Map(
    [...picks].filter(([key, pick]) => fileValueOf(key, pick) !== undefined),
  ) as unknown as SettingPicks;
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

// [LAW:types-are-the-program] A session's config layer as read. One that
// read holds its text (null for no file), the picks its settings are, by
// session key, and what of it this build does not read. One that did not (a
// text that does not parse, whose `globals` is no object, or that an edit
// cannot address) holds no pick and has no place to write one.
export type SessionConfig =
  | {
      readonly kind: "layer";
      readonly text: string | null;
      readonly picks: SettingPicks;
      readonly problems: readonly string[];
      // The next write drops retired globals and moves picks from flat
      // preset keys to their placement addresses.
      readonly obsolete: readonly Path[];
      readonly migrated: ReadonlySet<string>;
    }
  | {
      readonly kind: "unreadable";
      readonly text: string;
      readonly problem: string;
    };

export const NO_SESSION_CONFIG: SessionConfig = {
  kind: "layer",
  text: null,
  picks: NO_SETTINGS,
  problems: [],
  obsolete: [],
  migrated: new Set(),
};

const unreadable = (text: string, problem: string): SessionConfig => ({
  kind: "unreadable",
  text,
  problem,
});

// [LAW:dataflow-not-control-flow] What a layer is to each of its readers,
// whichever kind it is: the settings it picks, what its bar says of it, and
// why no setting can be written into it (null when one can).
export const picksOf = (config: SessionConfig): SettingPicks =>
  config.kind === "layer" ? config.picks : NO_SETTINGS;
export const problemsOf = (config: SessionConfig): readonly string[] =>
  config.kind === "layer" ? config.problems : [config.problem];
export const refusalOf = (config: SessionConfig): string | null =>
  config.kind === "layer" ? null : config.problem;

// [LAW:parse-dont-validate] The one read of a layer's text. What it reads
// as a layer, `sessionConfigWith` can write every setting into: the checks
// an edit would fail are made here, so no edit of a layer that read can.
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
  const placements = "placements" in doc ? doc.placements : {};
  if (!isPlainObject(placements))
    return unreadable(text, "`placements` is not an object");
  const picks = new Map<string, string>();
  const problems = Object.keys(doc)
    .filter(
      (key) => key !== "globals" && key !== "placements" && key !== "$schema",
    )
    .map(
      (key) =>
        `\`${key}\` is not recognised: a session configuration contains only \`globals\` and \`placements\``,
    );
  const obsolete: Path[] = [];
  for (const [field, value] of Object.entries(globals)) {
    const retired = retiredSharedPick(field);
    if (retired !== undefined) {
      problems.push(`globals.${field}: ${retired}, so it is dropped`);
      obsolete.push(["globals", field]);
      continue;
    }
    const key = KEY_OF_FIELD.get(field);
    if (key === undefined) {
      problems.push(`\`globals.${field}\` is no setting a session can pick`);
      continue;
    }
    const read = pickOf(field as ControlledField, value);
    if ("pick" in read) picks.set(key, read.pick);
    else problems.push(`\`globals.${field}\` ${read.problem}`);
  }
  // [LAW:no-silent-failure] A session file a release that filed per-segment
  // picks under their preset wrote holds each at `placements.<key>`. Each is
  // read as the pick at its address, which every preset now draws, so two
  // presets' differing picks of one address are one pick, and the bar says
  // which it kept. A pick held at the address itself outranks them.
  const legacy: string[] = [];
  const migrated = new Set<string>();
  for (const [old, value] of Object.entries(placements)) {
    const read = presetSettingOfKey(old);
    if (read === undefined || isPlainObject(value)) continue;
    legacy.push(old);
    if (
      typeof value !== "string" &&
      typeof value !== "number" &&
      typeof value !== "boolean"
    ) {
      problems.push(`placements.${old} must hold a string, number or boolean`);
      continue;
    }
    const key = placementSettingKey(read.identity, read.setting);
    const was = picks.get(key);
    if (was !== undefined && was !== String(value))
      problems.push(
        `placements.${old}: preset "${read.identity.preset}" picked ${JSON.stringify(String(value))} for "${read.setting}" of placement "${read.identity.id}", another preset ${JSON.stringify(was)}; a pick now reaches every preset placing it, so this session keeps ${JSON.stringify(String(value))}`,
      );
    picks.set(key, String(value));
    migrated.add(key);
  }
  // [LAW:one-source-of-truth] A per-segment setting sits at its address, as
  // in every other config file: `placements.<id>.<segment>.<setting>`.
  for (const [id, segments] of Object.entries(placements)) {
    if (legacy.includes(id)) continue;
    if (!isPlainObject(segments)) {
      problems.push(`placements.${id} must map segments to their settings`);
      continue;
    }
    for (const [segment, settings] of Object.entries(segments)) {
      if (!isPlainObject(settings)) {
        problems.push(
          `placements.${id}.${segment} must map settings to their values`,
        );
        continue;
      }
      for (const [setting, value] of Object.entries(settings)) {
        const key = placementSettingKey({ id, segment }, setting);
        if (
          isPlacementSetting(key) &&
          (typeof value === "string" ||
            typeof value === "number" ||
            typeof value === "boolean")
        ) {
          picks.set(key, String(value));
          migrated.delete(key);
        } else
          problems.push(
            `placements.${id}.${segment}.${setting} must name a setting and hold a string, number or boolean`,
          );
      }
    }
  }
  return {
    kind: "layer",
    text,
    picks: settingPicksOf(picks),
    problems,
    obsolete: [...obsolete, ...legacy.map((key): Path => ["placements", key])],
    migrated,
  };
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
  settings: SettingPicks,
): string | null {
  if (config.kind === "unreadable") return config.text;
  // [LAW:single-enforcer] Both kinds of session setting are edited by their
  // address. Keep existing comments and fields that this build cannot read.
  const pathOf = (key: string): Path => {
    const field = FIELD_OF_KEY.get(key);
    if (field !== undefined) return ["globals", field];
    const { address, setting } = placementSettingOfKey(key)!;
    return ["placements", address.id, address.segment, setting];
  };
  if (config.text === null) {
    if (settings.size === 0) return null;
    // Null-prototype records, so an id or segment such as `__proto__` is an
    // ordinary key.
    const document = Object.create(null) as Record<string, unknown>;
    for (const [key, pick] of settings) {
      const path = pathOf(key);
      const parent = path
        .slice(0, -1)
        .reduce<
          Record<string, unknown>
        >((at, part) => (at[part] ??= Object.create(null)) as Record<string, unknown>, document);
      parent[path.at(-1)!] = fileValueOf(key, pick)!;
    }
    return json5Text(document) + "\n";
  }
  let text = config.text;
  for (const path of config.obsolete) text = deleteValue(text, path, 1);
  // A migrated pick is on no path of the file's: it is written at its
  // address, never deleted from one.
  const onFile = (key: string) =>
    config.migrated.has(key) ? undefined : config.picks.get(key);
  for (const key of config.picks.keys()) {
    if (!settings.has(key) && onFile(key) !== undefined)
      text = deleteValue(text, pathOf(key), 1);
  }
  for (const [key, pick] of settings) {
    const was = onFile(key);
    if (was === undefined || !sameValue(key, was, pick))
      text = setValue(
        text,
        pathOf(key),
        json5Text(fileValueOf(key, pick)),
        JSON5_DIALECT,
      );
  }
  if (text === config.text) return text;
  return holdsNothing(text) ? null : text;
}

// [LAW:single-enforcer] The one edit of a layer by a writer of picks (a bar's
// click, a command at the session's prompt): its text once it holds
// `settings` over the picks it has, or why it cannot, for a layer that did
// not read or a pick that is no value of its setting. Taking nothing is never
// refused.
export function sessionConfigTaking(
  config: SessionConfig,
  settings: ReadonlyArray<readonly [string, string]>,
): { readonly text: string | null } | { readonly refused: string } {
  if (settings.length === 0) return { text: config.text };
  const refusal = refusalOf(config);
  if (refusal !== null)
    return {
      refused: `the configuration for this session cannot accept a setting until the configuration has been read: ${refusal}`,
    };
  for (const [key, pick] of settings) {
    const refused = refusedPick(key, pick);
    if (refused !== null) return { refused };
  }
  return {
    text: sessionConfigWith(
      config,
      settingPicksOf([...picksOf(config), ...settings]),
    ),
  };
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
  const before = picksOf(readSessionConfig(was));
  const after = picksOf(readSessionConfig(wrote));
  const on = readSessionConfig(file);
  const settings = new Map(picksOf(on));
  for (const key of before.keys()) if (!after.has(key)) settings.delete(key);
  for (const [key, pick] of after)
    if (before.get(key) !== pick) settings.set(key, pick);
  return sessionConfigWith(on, settingPicksOf(settings));
}

// A layer whose document holds no setting and nothing else is no layer. A
// comment is something someone wrote there, so a document that keeps one is
// kept. Such a document holds no string value, so a comment's opening
// anywhere in it is a comment.
function holdsNothing(text: string): boolean {
  const syntax = parseJson5Syntax(text);
  if (syntax.kind === "invalid" || !isPlainObject(syntax.value)) return false;
  const { globals, placements, ...rest } = syntax.value;
  return (
    !/\/\/|\/\*/.test(text) &&
    Object.keys(rest).length === 0 &&
    (placements === undefined ||
      (isPlainObject(placements) && Object.keys(placements).length === 0)) &&
    (globals === undefined ||
      (isPlainObject(globals) && Object.keys(globals).length === 0))
  );
}
