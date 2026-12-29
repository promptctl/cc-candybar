import type {
  ConfigSnapshot,
  Layer,
  LayerContent,
  PluginFile,
} from "../config/config-snapshot.js";
import { malformedTmuxError } from "../tmux-hint.js";
import { HOVER_KEY, NO_HOVER } from "../config/click-mode.js";
import { DEFAULT_DSL_CONFIG } from "../config/default-dsl-config.js";
import { DIAGNOSTICS_CLOSED } from "../config/door.js";
import {
  FIRST_PAGE,
  menuOfKey,
  PAGE_HOLDING_CURRENT,
} from "../config/menu-keys.js";
import { runDeclaresEnvironment } from "../config/action.js";
import { entryOf, parseDocument } from "../config/json5-edit.js";
import {
  textsOf,
  type Address,
  type Change as ConfigChange,
} from "../config/config-changes.js";
import type { PlacementSeed } from "../config/layout-ops.js";
import { isPlainObject } from "../config/loader/validate-core.js";
import { synthesizeSettingsMenu } from "../config/settings-menu.js";
import { sessionKeyKind } from "../config/session-key.js";
import { stateGateOf, type Gate } from "../config/gates/state-validators.js";
import type { WorldState } from "../facts/world-state.js";
import type { WireFrame } from "../render/frame.js";
import type {
  CommandReply,
  Effect,
  EffectOutcome,
  Event,
  EventInput,
  FeedFrame,
  LandedLayer,
  PushedFrame,
  RendererBoot,
  RendererOutput,
  SessionConfig,
} from "../renderer-interface/interface.js";
import type {
  RecordedConstruction,
  RecordingEntry,
} from "../renderer-interface/recording.js";
import type {
  HandedSession,
  StoredSession,
  StoreWrite,
} from "../renderer-interface/stored-state.js";
import type {
  Change as StepChange,
  SessionHistory,
} from "../renderer-interface/history-storage.js";
import type { StoredNavigation } from "../renderer-interface/navigation-storage.js";
import type {
  EditFile,
  StoredEdit,
} from "../renderer-interface/edit-storage.js";
import type {
  CheckedRenderRequest,
  SessionContext,
} from "../renderer-interface/request-context.js";
import { noFormFor, UNKNOWN_TAG } from "../renderer-interface/unknown.js";
import { validateHookData } from "../utils/schema-validator.js";
import { agentOf } from "../agents/registry.js";
import { isEnvironmentOutput } from "./environment-output.js";
import type { DebugSnapshot } from "./foundations/debug-types.js";
import type { SessionId } from "./foundations/session-id.js";

const SESSION_ENVIRONMENT =
  "a declared environment source supplied a value; record with that variable unset";
const ENVIRONMENT_OUTPUT =
  "a command returned data after receiving a session environment; record without that command output";
const ACTION_ENVIRONMENT =
  "an action supplies environment values; record without its environment overlay";
const UNKNOWN_CONFIG =
  "config or plugin text could not be inspected for action environments; fix its syntax before recording";
const UNKNOWN_DECLARATION =
  "a run's declaration could not be inspected for an action environment; record with a daemon of the renderer's build";
const UNKNOWN_SESSION_STATE =
  "a session's saved state contains values of unknown origin; record from a new session";

// [LAW:effects-at-boundaries] Export permits the original bytes or refuses the
// capture. An environment reading can become arbitrary text in a frame,
// write or diagnostic, so deleting its field cannot produce a faithful replay.
function worldProblem({ env, runs, daemon }: WorldState): string | null {
  if (Object.values(env).some((fact) => fact.kind === "ok"))
    return SESSION_ENVIRONMENT;
  return Object.values(runs).some(isEnvironmentOutput) ||
    daemon.held.some(({ event }) => isEnvironmentOutput(event))
    ? ENVIRONMENT_OUTPUT
    : null;
}

// Hooks preserve client-supplied extensions. Explicit environment fields can
// be nested inside known hook fields, which are not projected by the checkpoint.
function hookCarriesEnvironment(hook: unknown): boolean {
  const remaining = [hook];
  while (remaining.length > 0) {
    const value = remaining.pop();
    if (Array.isArray(value)) {
      for (const item of value) remaining.push(item);
    } else if (isPlainObject(value)) {
      for (const [key, field] of Object.entries(value)) {
        if (key === "env" || key === "environment") return true;
        remaining.push(field);
      }
    }
  }
  return false;
}

function contextProblem(request: CheckedRenderRequest): string | null {
  // [LAW:no-silent-failure] Fail closed on export: inspect the raw agent
  // passthrough bag that crosses into the recording and refuse unrecognized
  // top-level keys or nested env/environment entries rather than exporting
  // unvetted client fields. Private fields never reach the bag
  // (passthroughFieldsOf).
  const fields = request.sighting.fields;
  if (
    fields !== undefined &&
    (validateHookData(fields, agentOf(request.sighting.agent).hook).report
      .unknownTopLevelFields.length > 0 ||
      hookCarriesEnvironment(fields))
  )
    return "the client hook contains unrecognized data; record with a supported hook payload";
  // [LAW:one-source-of-truth] Only the hint checkpoint knows which values
  // were refused, and the checked request carries what it refused.
  const refused = request.refusedHints;
  const malformed = refused.find((r) => r.why === "malformed-tmux");
  if (malformed)
    return `${malformedTmuxError(malformed.sent)}; record from a session whose $TMUX names its server`;
  return refused.length > 0
    ? "the client supplied unparsed hints; record with a supported statusline client"
    : null;
}

// [LAW:parse-dont-validate] Check the source being saved, even if an action
// never draws or a later file replaces it: an action's environment is in the
// source whether or not the action runs. The document parser also refuses
// duplicate keys, whose overwritten values still occur in that source text.
function configTextProblem(text: string): string | null {
  try {
    const actions = entryOf(parseDocument(text), "actions")?.value;
    if (actions?.kind !== "object") return null;
    for (const { value } of actions.entries) {
      const env = entryOf(value, "env")?.value;
      if (
        env !== undefined &&
        env.kind !== "null" &&
        (env.kind !== "object" || env.entries.length > 0)
      )
        return ACTION_ENVIRONMENT;
    }
    return null;
  } catch {
    // The recording includes raw source bytes. A syntax error cannot prove
    // that those bytes are safe to export, and its parser error can quote them.
    return UNKNOWN_CONFIG;
  }
}

// [LAW:single-enforcer] The one place a walk stops: at the first item that
// cannot be exported.
function firstProblem<T>(
  items: Iterable<T>,
  problemOf: (item: T) => string | null,
): string | null {
  for (const item of items) {
    const problem = problemOf(item);
    if (problem !== null) return problem;
  }
  return null;
}

const each =
  <T>(rule: (item: T) => string | null) =>
  (items: Iterable<T>): string | null =>
    firstProblem(items, rule);

// [LAW:types-are-the-program] A record's table: the rule each of its fields
// is held to. A table has an entry for every field its record's type names
// with a string (a recording is JSON, which writes no other), so a field
// added to that type does not compile until it has a rule here. A record
// held in a field is asked about field by field only where that field's rule
// is itself a table: one admitted whole under a named admission (a turn's
// `trouble`, a config's `repo`) is ruled on as one, so a field it gains is
// not asked about here. A nested table is typed by the type its field
// declares, since a rule written for a record of fewer fields still compiles
// where one of more is held. A rule is also handed the record its field is
// of, for a field that means nothing alone: a pick's value without its key.
export type Rules<T> = {
  readonly [Field in keyof T & string]-?: (
    held: NonNullable<T[Field]>,
    of: T,
  ) => string | null;
};

// The tables of a union's forms, by the tag that tells them apart: a form
// added to the union does not compile until it has its table. A form's tag
// has no entry in its table, since choosing the table is its rule.
export type FormRules<U, Tag extends keyof U & string> = {
  readonly [Form in U[Tag] & string]: Rules<
    Omit<Extract<U, Record<Tag, Form>>, Tag>
  >;
};

// Whether a type can hold text. A number, a boolean and a literal tag cannot,
// nor can the two ids a checkpoint makes of a string (a session's, a
// placement seed). A plain `string` can, and so can any other branded one
// and whatever is not one of these, a record included: a record is ruled on
// by its own table.
type HoldsText<T> =
  T extends ReadonlyArray<infer Item>
    ? HoldsText<Item>
    : T extends number | boolean | null | undefined | SessionId | PlacementSeed
      ? false
      : T extends string
        ? string extends T
          ? true
          : T extends object
            ? true
            : false
        : true;
type Textless<V> = [HoldsText<V>] extends [false] ? V : never;

// [LAW:types-are-the-program] A field admitted without a look, because its
// type can hold no text. Given to a field whose type can, it does not
// compile, so a text field is never admitted by this rule.
export const holdsNoText = <V>(_held: Textless<V>): null => null;

// [LAW:single-enforcer] How a field that holds text is held. A value that is
// config text (a config's document, or a change to one) or an action's
// environment by its kind is held to that kind's rule wherever it crosses,
// in a turn's input or in its output, even where it could only have come
// from an input already ruled on. A field that holds text of neither kind,
// and that no other rule reads, is admitted by name: each admission below
// says what its text is.

// The host's own text: a digest, seed or clock it minted, its locale, a path
// it resolved, its word for what it could not read. It says where a config
// lies or what the host is, and quotes nothing a config says.
const hostsOwn = (_text: unknown): null => null;

// Text of neither kind that a renderer made of inputs this gate ruled on: a
// copied text, a pick, a diagnostic. Coming of ruled inputs admits no field
// of either kind.
const ofRuledInputs = (_text: unknown): null => null;

// What a client says back of a frame this host drew: the words of a link it
// clicked, the name of a region it hovers. A click names a run by its action
// alone: the environment the frame evaluated is the link's evidence, which
// the host keeps and sends no renderer.
const saidBackOfAFrame = (_text: unknown): null => null;

// The host's account of why an effect did not land: it failed, was refused,
// met the daemon's close or was skipped. It quotes what the effect named (a
// setting a change addressed, a slash line) and what stopped it (where a
// file stopped parsing, what a program printed). A change addresses a
// persist target, none of which lies in an action's environment, and what a
// run's program printed after it was given an environment marks its outcome,
// which is refused whole.
const whyItDidNotLand = (_reason: string): null => null;

// [LAW:no-silent-failure] What the types rule out can still arrive: a record
// another build made, or one this build made wrong. A field with no rule and
// a form with no table are refused by name, as an item the wire has no form
// for is (src/renderer-interface/unknowns-in.ts).
const noRule = (what: string, named: string): string =>
  `${noFormFor("daemon", what, named)}; record with a daemon of the renderer's build`;

// [LAW:single-enforcer] The one walk of a record by its table. Every field
// the record itself holds has a rule or the record is refused, and the rules
// are then asked in the order the table lists them. A field that holds
// nothing (null, or left out) has nothing to export.
function problemIn<T extends object>(
  record: T,
  rules: Rules<T>,
): string | null {
  return (
    firstProblem(Object.keys(record), (field) =>
      Object.hasOwn(rules, field) ? null : noRule("field", field),
    ) ??
    firstProblem(Object.keys(rules) as Array<keyof T & string>, (field) => {
      const held = record[field];
      return held == null ? null : rules[field](held, record);
    })
  );
}

const heldTo =
  <T extends object>(rules: Rules<T>) =>
  (record: T): string | null =>
    problemIn(record, rules);

// [LAW:single-enforcer] The one place a form meets its table, or is refused
// for having none.
function formHeldTo<U extends object, Tag extends keyof U & string>(
  tag: Tag,
  forms: FormRules<U, Tag>,
): (form: U) => string | null {
  // [LAW:types-are-the-program] exception: the checker cannot follow that
  // the table at a form's tag is that form's, which `FormRules` states. Each
  // table is told its tag, the one field of a form no table lists.
  const tables = new Map(
    Object.entries<object>(forms).map(([named, rules]) => [
      named,
      { ...rules, [tag]: holdsNoText } as unknown as Rules<U>,
    ]),
  );
  return (form) => {
    const named = String(form[tag]);
    const rules = tables.get(named);
    return rules === undefined ? noRule(tag, named) : problemIn(form, rules);
  };
}

// [LAW:parse-dont-validate] A change holds a setting's text, not its file's,
// so each text it carries is checked as the document it was part of: set at
// its address.
const configChangeProblem = (change: ConfigChange): string | null =>
  firstProblem(textsOf(change), (text) =>
    configTextProblem(placedAt(change.at, text)),
  );

// `text` as the document holding it at `at`. Each value ends its line, so a
// comment closing it cannot swallow the brace after it.
const placedAt = (at: Address, text: string): string =>
  at.reduceRight((inner, key) => `{${JSON.stringify(key)}: ${inner}\n}`, text);

// A plugin's definition as discovery read it. One it could not read holds
// the read's error and none of the file.
const pluginProblem = heldTo<PluginFile>({
  scope: holdsNoText,
  path: hostsOwn,
  definition: formHeldTo<PluginFile["definition"], "kind">("kind", {
    text: { text: configTextProblem, dir: hostsOwn, storage: hostsOwn },
    unreadable: { error: hostsOwn },
  }),
});

// [LAW:single-enforcer] Every text a config holds, its layers' and their
// plugins' and its own plugins', is held to the one rule a config text has.
const configProblem = heldTo<ConfigSnapshot>({
  chain: each(
    heldTo<Layer>({
      role: holdsNoText,
      path: hostsOwn,
      content: formHeldTo<LayerContent, "kind">("kind", {
        text: { text: configTextProblem },
        absent: {},
        unreadable: { error: hostsOwn },
      }),
      // Each is named by its entry in the layer's own `plugins` list, a span
      // of the text `content` holds to its rule.
      listed: (listed) => firstProblem(Object.values(listed), pluginProblem),
    }),
  ),
  plugins: each(pluginProblem),
  repo: hostsOwn,
  strays: hostsOwn,
  checkout: hostsOwn,
  notices: hostsOwn,
  watch: hostsOwn,
});

function frameHasActionEnvironment({ rows }: WireFrame): boolean {
  return rows.some(({ runs }) =>
    runs.some(
      ({ link }) =>
        typeof link === "object" &&
        link.kind === "action" &&
        link.effects.some(
          (effect) =>
            "kind" in effect && Object.keys(effect.evaluated.env).length > 0,
        ),
    ),
  );
}

// [LAW:one-source-of-truth] The bundled actions are a public vocabulary of
// concrete key/value pairs. A session's own config can add private names to
// that vocabulary, so it cannot establish what is safe to export at boot.
function knownPick(
  gate: Gate,
  unrestricted: ReadonlySet<string>,
  key: string,
  value: string,
): boolean {
  const keyKind = sessionKeyKind(key);
  const { kind } = keyKind;
  // Edit mode's own state (its mode, its view) is bundled vocabulary, held by
  // every open edit's writes, and judged as any menu's is. A placement's
  // draft holds a value from the session's own config, so its origin is
  // unknown.
  if (
    kind === "plain" ||
    kind === "record" ||
    (keyKind.kind === "edit" && keyKind.part === "draft")
  )
    return false;
  if (key === HOVER_KEY) return value === NO_HOVER;
  // An integer action accepts arbitrary strings of digits. Admit only the
  // fixed public markers of its owner. A newly introduced integer action
  // otherwise remains private until its recording domain is known.
  if (unrestricted.has(key)) {
    if (kind === "viewer") return value === DIAGNOSTICS_CLOSED;
    return (
      menuOfKey(key)?.page === true &&
      (value === FIRST_PAGE || value === PAGE_HOLDING_CURRENT)
    );
  }
  const result = gate.validate(key, value);
  return result.ok && result.value === value;
}

interface Judge {
  readonly gate: Gate;
  readonly keys: ReadonlySet<string>;
  readonly unrestricted: ReadonlySet<string>;
}
// [LAW:carrying-cost] The bundled menu is built once, and only when a session
// first holds a value to judge by it.
// [LAW:no-shared-mutable-globals] exception: the judge is derived only from
// the constant bundled config through a keyspace no one else holds, and its
// gate is read-only once built, so it cannot go stale.
let bundledJudge: Judge | undefined;
const judge = (): Judge => (bundledJudge ??= judgeOfBundled());
function judgeOfBundled(): Judge {
  const bundled = synthesizeSettingsMenu(DEFAULT_DSL_CONFIG);
  const gate = stateGateOf(bundled);
  return {
    gate,
    keys: new Set([...gate.listKeys(), HOVER_KEY]),
    unrestricted: new Set(
      Object.values(bundled.actions).flatMap((action) =>
        "set" in action && "int" in action ? [action.set] : [],
      ),
    ),
  };
}

// A cleared write still publishes its key, which can be an author's name.
const known = (key: string, value: string | null): boolean =>
  value === null
    ? judge().keys.has(key)
    : knownPick(judge().gate, judge().unrestricted, key, value);
const unknownUnless = (allKnown: boolean): string | null =>
  allKnown ? null : UNKNOWN_SESSION_STATE;

const visitsProblem = ({ visits }: StoredNavigation): string | null =>
  unknownUnless(
    visits.every(({ from, to }) =>
      [...from, ...to].every(({ key, value }) => known(key, value)),
    ),
  );

type SessionStep = Omit<
  Extract<StepChange, { readonly kind: "session" }>,
  "kind"
>;

// [LAW:single-enforcer] The one walk of a session's history, handed or
// written. A layer's step holds config changes, held to their rule either
// way. How a session's own step is held is the caller's to say: a handed
// history's picks predate the recording, and a written one's are its turn's.
const historyHeldTo = (session: Rules<SessionStep>) => {
  const step = formHeldTo<StepChange, "kind">("kind", {
    session,
    layer: {
      role: holdsNoText,
      digest: hostsOwn,
      changes: (changes) => {
        const problem = firstProblem(changes, configChangeProblem);
        return problem === null
          ? null
          : `${problem} or record from a new session`;
      },
    },
  });
  return heldTo<SessionHistory>({
    past: each(each(step)),
    future: each(each(step)),
  });
};

// A pick a handed history holds was made before the recording: its key is
// published whichever side is cleared, and each value it took is held with
// that key. A value known under its key makes the key known, so the three
// rules refuse exactly the picks that holding both sides whole does.
const handedHistoryProblem = historyHeldTo({
  key: (key) => unknownUnless(known(key, null)),
  before: (before, { key }) => unknownUnless(known(key, before)),
  after: (after, { key }) => unknownUnless(known(key, after)),
});

// A pick a turn's own history holds is one the turn made.
const writtenHistoryProblem = historyHeldTo({
  key: ofRuledInputs,
  before: ofRuledInputs,
  after: ofRuledInputs,
});

// [LAW:single-enforcer] A guarded draft exports both sides of its write.
const editProblem = heldTo<StoredEdit>({
  writes: (writes) =>
    unknownUnless(
      writes.every(
        ({ key, before, value }) =>
          (before === undefined || known(key, before)) && known(key, value),
      ),
    ),
  files: each(heldTo<EditFile>({ path: hostsOwn, text: configTextProblem })),
  base: configProblem,
  history: handedHistoryProblem,
  navigation: visitsProblem,
  origin: hostsOwn,
});

// [LAW:effects-at-boundaries] Refuse unproven historical values at export,
// when all their original text is still private. Replay needs a handed
// session whole: its picks, its config layer's text, both sides of its
// history's changes, the menu values of its visits, and its open edit with
// the config it pinned, the files and keys it wrote and its own steps.
// [LAW:single-enforcer] Each value is held to the one rule its kind has,
// wherever in the session it is held: a pick's, a config text's.
const storedProblem = heldTo<StoredSession>({
  picks: (picks) =>
    unknownUnless(
      Object.entries(picks).every(([key, value]) => known(key, value)),
    ),
  config: configTextProblem,
  history: handedHistoryProblem,
  navigation: visitsProblem,
  edit: editProblem,
});

type Landed = Extract<EffectOutcome, { readonly kind: "ok" }>;

// [LAW:single-enforcer] What a landing answers is the host's reading of the
// files as they stand, which no earlier input handed the renderer: the
// session's config layer once its picks landed, and a layer's changes made
// again over a file that had moved. Both are config text, held to its rule.
const landingProblem = formHeldTo<EffectOutcome, "kind">("kind", {
  ok: {
    sessionConfig: heldTo<NonNullable<Landed["sessionConfig"]>>({
      text: configTextProblem,
    }),
    rebased: each(
      heldTo<LandedLayer>({
        digest: hostsOwn,
        changes: each(configChangeProblem),
      }),
    ),
  },
  failed: { reason: whyItDidNotLand },
  refused: { reason: whyItDidNotLand },
  closing: { reason: whyItDidNotLand },
  skipped: { reason: whyItDidNotLand },
});

type Start = Extract<Event, { readonly kind: "start" }>;

const eventProblem = formHeldTo<Event, "kind">("kind", {
  start: {
    viewers: saidBackOfAFrame,
    sessions: each(
      heldTo<SessionConfig>({
        worldState: worldProblem,
        context: contextProblem,
      }),
    ),
    configs: each(
      heldTo<Start["configs"][number]>({
        origin: hostsOwn,
        config: configProblem,
        retained: (retained) =>
          typeof retained === "object" ? configProblem(retained) : null,
      }),
    ),
  },
  context: {
    worldState: worldProblem,
    context: contextProblem,
    startup: holdsNoText,
  },
  "world-state": { worldState: worldProblem },
  "effect-done": {
    session: holdsNoText,
    of: holdsNoText,
    // The mark of a session environment is no field of an outcome's type, so
    // it is read off the outcome whole.
    outcome: (outcome) =>
      isEnvironmentOutput(outcome)
        ? ENVIRONMENT_OUTPUT
        : landingProblem(outcome),
  },
  config: { origin: hostsOwn, config: configProblem },
  request: { id: holdsNoText, context: contextProblem },
  click: {
    click: saidBackOfAFrame,
    placementSeed: holdsNoText,
    received: holdsNoText,
    coldConfig: configProblem,
    context: heldTo<SessionContext>({
      session: holdsNoText,
      durable: hostsOwn,
      live: contextProblem,
    }),
  },
  "session-config": { session: holdsNoText, text: configTextProblem },
  "session-removed": { session: holdsNoText },
  retire: { session: holdsNoText },
  viewers: { viewers: saidBackOfAFrame },
  due: { pendingClicks: holdsNoText },
  stats: {},
  debug: { what: holdsNoText },
  "close-journal": {},
  "close-views": {},
});

// [LAW:single-enforcer] Every field of an input has one export disposition.
// The check reads the checked renderer input, never the host's environment
// book.
export const recordingInputProblem = heldTo<EventInput>({
  kind: holdsNoText,
  at: holdsNoText,
  tick: holdsNoText,
  released: holdsNoText,
  handed: each(
    heldTo<HandedSession>({ session: holdsNoText, stored: storedProblem }),
  ),
  event: eventProblem,
});

// [LAW:single-enforcer] A boot is written to a recording as a turn is, and
// it is the first of a renderer's inputs: what a turn says of its inputs is
// admitted only because each of them was ruled on, this one among them.
export const recordingBootProblem = heldTo<
  Extract<RecordingEntry, { readonly kind: "boot" }>
>({
  kind: holdsNoText,
  input: heldTo<RendererBoot>({
    hostClock: hostsOwn,
    settingsSchema: holdsNoText,
    nativeWindowSupported: holdsNoText,
    settingsReels: holdsNoText,
    settingsTransactions: holdsNoText,
    juicedStartup: holdsNoText,
    locations: hostsOwn,
    region: hostsOwn,
    memoryLimitBytes: holdsNoText,
  }),
  result: formHeldTo<RecordedConstruction, "kind">("kind", {
    built: {},
    refused: { failure: ofRuledInputs },
  }),
});

const PUT = { kind: holdsNoText, key: holdsNoText };

// [LAW:effects-at-boundaries] A recording carries what a turn wrote of a
// session as well as what a hand-off read of it, and a write is exported
// whole: the config layer's two texts, a history's changes and an edit are
// held to the rules a handed session's are. The picks and visits a turn
// writes are the turn's own; the origin of one is judged where a session is
// handed in.
const writeProblem = formHeldTo<StoreWrite, "store">("store", {
  "session-state": { ...PUT, value: ofRuledInputs },
  navigation: { ...PUT, value: ofRuledInputs },
  "settings-history": { ...PUT, value: writtenHistoryProblem },
  edit: { ...PUT, value: editProblem },
  "session-config": {
    ...PUT,
    value: configTextProblem,
    was: configTextProblem,
  },
});

// [LAW:one-source-of-truth] Both surfaces carry the same typed action links.
// The run's environment stays in the link at draw time. On click it is kept
// as host-only run evidence and is absent from the renderer's run request.
const frameProblem = (frame: WireFrame): string | null =>
  frameHasActionEnvironment(frame) ? ACTION_ENVIRONMENT : null;

// [LAW:one-source-of-truth] A run's declaration spells its action's program
// and environment as the config declares them, so it is the action's
// environment wherever it is exported. Whether it declares one is asked of
// the module that spells it, and a declaration that does not read is refused.
function declarationProblem(declaration: string): string | null {
  const declares = runDeclaresEnvironment(declaration);
  if (declares.kind === "failed") return UNKNOWN_DECLARATION;
  return declares.value ? ACTION_ENVIRONMENT : null;
}

const NAMED = { id: holdsNoText, session: holdsNoText };
// The changes to one layer's file, as a click's change and a settings
// commit's layer both hold them.
const LAYER_CHANGES = {
  target: ofRuledInputs,
  changes: each(configChangeProblem),
};
type Commit = Extract<Effect, { readonly kind: "settings-commit" }>;

const effectProblem = formHeldTo<Effect, "kind">("kind", {
  present: {
    ...NAMED,
    surface: holdsNoText,
    request: holdsNoText,
    frame: frameProblem,
    displayedEvents: ofRuledInputs,
    trouble: ofRuledInputs,
  },
  change: { ...NAMED, ...LAYER_CHANGES },
  "settings-commit": {
    ...NAMED,
    picks: ofRuledInputs,
    layers: each(heldTo<Commit["layers"][number]>(LAYER_CHANGES)),
  },
  copy: { ...NAMED, text: ofRuledInputs },
  open: { ...NAMED, target: ofRuledInputs },
  "type-slash": {
    ...NAMED,
    agent: ofRuledInputs,
    pane: ofRuledInputs,
    line: ofRuledInputs,
  },
  "launch-agent": {
    ...NAMED,
    agent: ofRuledInputs,
    pane: ofRuledInputs,
    dir: ofRuledInputs,
    command: ofRuledInputs,
  },
  run: {
    ...NAMED,
    action: ofRuledInputs,
    declaration: declarationProblem,
    capture: holdsNoText,
    cwd: ofRuledInputs,
    refreshes: ofRuledInputs,
  },
  "approve-repo": {
    ...NAMED,
    origin: ofRuledInputs,
    dir: ofRuledInputs,
    answer: holdsNoText,
  },
  // An effect this daemon has no form for refuses the capture where its
  // entry is written.
  [UNKNOWN_TAG]: { ...NAMED, named: ofRuledInputs },
});

// [LAW:single-enforcer] A debug reply's config is the config as a file
// writes it, its actions and their environments among it, so it is held to
// the one rule a config text has, as the text it spells.
const replyProblem = formHeldTo<CommandReply, "kind">("kind", {
  stats: { stats: ofRuledInputs },
  debug: {
    snapshot: formHeldTo<DebugSnapshot, "what">("what", {
      vars: { vars: ofRuledInputs },
      segments: { segments: ofRuledInputs },
      config: { config: (config) => configTextProblem(JSON.stringify(config)) },
    }),
  },
  "close-journal": {},
  "close-views": {},
});

// [LAW:single-enforcer] What a turn answers holds text taken from config: a
// frame's words, a copied text, an opened target, a run's name and
// declaration, the changes a click made, the picks it wrote. Each field
// that holds text says how it is held: to a rule, where its type holds
// config text or an action's environment by what it is, and otherwise by
// the admission of what a renderer made of ruled inputs.
const ANSWER = {
  record: ofRuledInputs,
  diagnostics: ofRuledInputs,
  subscriptions: ofRuledInputs,
  wake: holdsNoText,
  stored: each(writeProblem),
  effects: each(effectProblem),
  frames: each(
    heldTo<PushedFrame>({
      session: holdsNoText,
      frame: formHeldTo<FeedFrame, "kind">("kind", {
        drawn: {
          receipt: holdsNoText,
          bar: frameProblem,
          handoff: frameProblem,
          terminal: ofRuledInputs,
          displayedEvents: ofRuledInputs,
        },
        failed: { message: ofRuledInputs },
      }),
    }),
  ),
};

export const recordingOutputProblem = formHeldTo<RendererOutput, "kind">(
  "kind",
  {
    answered: { reply: replyProblem, ...ANSWER },
    threw: { failure: ofRuledInputs, secondary: ofRuledInputs, ...ANSWER },
  },
);
