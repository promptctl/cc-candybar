import type { ConfigSnapshot } from "../config/config-snapshot.js";
import { malformedTmuxError } from "../tmux-hint.js";
import { HOVER_KEY, NO_HOVER } from "../config/click-mode.js";
import { DEFAULT_DSL_CONFIG } from "../config/default-dsl-config.js";
import { DIAGNOSTICS_CLOSED } from "../config/door.js";
import {
  FIRST_PAGE,
  menuOfKey,
  PAGE_HOLDING_CURRENT,
} from "../config/menu-keys.js";
import { entryOf, parseDocument } from "../config/json5-edit.js";
import {
  textsOf,
  type Address,
  type Change as ConfigChange,
} from "../config/config-changes.js";
import { isPlainObject } from "../config/loader/validate-core.js";
import { synthesizeSettingsMenu } from "../config/settings-menu.js";
import { isPlacementSettingKey } from "../config/placement-identity.js";
import { sessionKeyKind } from "../config/session-key.js";
import { stateGateOf, type Gate } from "../config/gates/state-validators.js";
import type { WorldState } from "../facts/world-state.js";
import type { WireFrame } from "../render/frame.js";
import type {
  Event,
  EventInput,
  RendererOutput,
} from "../renderer-interface/interface.js";
import type { StoredSession } from "../renderer-interface/stored-state.js";
import type { SessionHistory } from "../renderer-interface/history-storage.js";
import type { StoredNavigation } from "../renderer-interface/navigation-storage.js";
import type { StoredEdit } from "../renderer-interface/edit-storage.js";
import type { CheckedRenderRequest } from "../renderer-interface/request-context.js";
import { validateHookData } from "../utils/schema-validator.js";
import { agentOf } from "../agents/registry.js";
import { isEnvironmentOutput } from "./environment-output.js";

const SESSION_ENVIRONMENT =
  "a declared environment source supplied a value; record with that variable unset";
const ENVIRONMENT_OUTPUT =
  "a command returned data after receiving a session environment; record without that command output";
const ACTION_ENVIRONMENT =
  "an action supplies environment values; record without its environment overlay";
const UNKNOWN_CONFIG =
  "config or plugin text could not be inspected for action environments; fix its syntax before recording";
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

// [LAW:parse-dont-validate] An undo step holds a setting's text, not its
// file's, so each text it carries is checked as the document it was part of:
// set at its address.
const configChangeProblem = (change: ConfigChange): string | null =>
  firstProblem(textsOf(change), (text) =>
    configTextProblem(placedAt(change.at, text)),
  );

// `text` as the document holding it at `at`. Each value ends its line, so a
// comment closing it cannot swallow the brace after it.
const placedAt = (at: Address, text: string): string =>
  at.reduceRight((inner, key) => `{${JSON.stringify(key)}: ${inner}\n}`, text);

// [LAW:single-enforcer] Every text a config holds, its layers' and their
// plugins' and its own plugins', is held to the one rule a config text has.
const configProblem = ({ chain, plugins }: ConfigSnapshot): string | null =>
  firstProblem(
    [
      ...chain.flatMap(({ content, listed }) => [
        content,
        ...Object.values(listed).map(({ definition }) => definition),
      ]),
      ...plugins.map(({ definition }) => definition),
    ].flatMap((source) => (source.kind === "text" ? [source.text] : [])),
    configTextProblem,
  );

// [LAW:single-enforcer] Every input kind has one export disposition. The
// check reads the checked renderer input, never the host's environment book.
export const recordingInputProblem = ({
  event,
  handed,
}: EventInput): string | null =>
  firstProblem(handed, ({ stored }) => storedProblem(stored)) ??
  eventProblem(event);

function eventProblem(event: Event): string | null {
  switch (event.kind) {
    case "start":
      return (
        firstProblem(
          event.sessions,
          ({ context, worldState }) =>
            worldProblem(worldState) ?? contextProblem(context),
        ) ??
        firstProblem(
          event.configs.flatMap(({ config, retained }) =>
            typeof retained === "object" ? [config, retained] : [config],
          ),
          configProblem,
        )
      );
    case "context":
      return worldProblem(event.worldState) ?? contextProblem(event.context);
    case "world-state":
      return worldProblem(event.worldState);
    case "effect-done":
      return isEnvironmentOutput(event.outcome) ? ENVIRONMENT_OUTPUT : null;
    case "config":
      return configProblem(event.config);
    case "request":
      return contextProblem(event.context);
    case "click": {
      const problem = event.coldConfig && configProblem(event.coldConfig);
      if (problem) return problem;
      const live = event.context?.live;
      return live == null ? null : contextProblem(live);
    }
    case "stats":
    case "debug":
    case "close-journal":
    case "close-views":
    case "due":
    case "viewers":
    case "retire":
    case "session-removed":
      return null;
    case "session-config":
      return event.text === null ? null : configTextProblem(event.text);
  }
}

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

// [LAW:one-source-of-truth] Both surfaces carry the same typed action links.
// The run's environment stays in the link at draw time. On click it is kept
// as host-only run evidence and is absent from the renderer's run request.
export function recordingOutputProblem(
  output: Pick<RendererOutput, "effects" | "frames" | "stored">,
): string | null {
  // [LAW:effects-at-boundaries] A recording carries edits produced during
  // a turn as well as edits handed in after a restart.
  const edits = output.stored.flatMap((write) =>
    write.store === "edit" && write.value !== null ? [write.value] : [],
  );
  return (
    firstProblem(edits, editProblem) ??
    (output.effects.some(
      (effect) =>
        effect.kind === "present" && frameHasActionEnvironment(effect.frame),
    ) ||
    output.frames.some(
      ({ frame }) =>
        frame.kind === "drawn" &&
        (frameHasActionEnvironment(frame.bar) ||
          (frame.handoff !== null && frameHasActionEnvironment(frame.handoff))),
    )
      ? ACTION_ENVIRONMENT
      : null)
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
  // every open edit's writes, and judged as any menu's is. A per-segment
  // setting's pick can come from the session's own file, written by hand, so
  // its origin is unknown.
  if (kind === "plain" || kind === "record" || isPlacementSettingKey(key))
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
// A part a session holds no file of has nothing to export.
const ifHeld = <T>(
  part: T | null,
  problemOf: (held: T) => string | null,
): string | null => (part === null ? null : problemOf(part));

const visitsProblem = ({ visits }: StoredNavigation): string | null =>
  unknownUnless(
    visits.every(({ from, to }) =>
      [...from, ...to].every(({ key, value }) => known(key, value)),
    ),
  );

const historyProblem = ({ past, future }: SessionHistory): string | null =>
  firstProblem([...past, ...future].flat(), (change) => {
    if (change.kind === "session")
      return unknownUnless(
        known(change.key, change.before) && known(change.key, change.after),
      );
    const problem = firstProblem(change.changes, configChangeProblem);
    return problem === null ? null : `${problem} or record from a new session`;
  });

// [LAW:single-enforcer] A guarded draft exports both sides of its write.
const editProblem = (open: StoredEdit): string | null =>
  unknownUnless(
    open.writes.every(
      ({ key, before, value }) =>
        (before === undefined || known(key, before)) && known(key, value),
    ),
  ) ??
  firstProblem(open.files, ({ text }) => ifHeld(text, configTextProblem)) ??
  configProblem(open.base) ??
  historyProblem(open.history) ??
  ifHeld(open.navigation, visitsProblem);

// [LAW:effects-at-boundaries] Refuse unproven historical values at export,
// when all their original text is still private. Replay needs a handed
// session whole: its picks, its config layer's text, both sides of its
// history's changes, the menu values of its visits, and its open edit with
// the config it pinned, the files and keys it wrote and its own steps.
// [LAW:single-enforcer] Each value is held to the one rule its kind has,
// wherever in the session it is held: a pick's, a config text's.
const storedProblem = (session: StoredSession): string | null =>
  ifHeld(session.picks, (picks) =>
    unknownUnless(
      Object.entries(picks).every(([key, value]) => known(key, value)),
    ),
  ) ??
  ifHeld(session.config, configTextProblem) ??
  ifHeld(session.history, historyProblem) ??
  ifHeld(session.navigation, visitsProblem) ??
  ifHeld(session.edit, editProblem);
