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
import { sessionKeyKind } from "../config/session-key.js";
import {
  makeStateKeyspace,
  type Gate,
} from "./foundations/state-validators.js";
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
import {
  PRIVATE_HOOK_FIELDS,
  validateHookData,
} from "../utils/schema-validator.js";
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
  // top-level keys, PII fields (such as Antigravity's `email`), or nested
  // env/environment entries rather than exporting unvetted or private fields.
  const fields = request.sighting.fields;
  if (fields !== undefined) {
    if (Object.keys(fields).some((key) => PRIVATE_HOOK_FIELDS.has(key)))
      return "the client hook contains private account data (email); record without account fields";
    if (
      validateHookData(fields).report.unknownTopLevelFields.length > 0 ||
      hookCarriesEnvironment(fields)
    )
      return "the client hook contains unrecognized data; record with a supported hook payload";
  }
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

// [LAW:parse-dont-validate] An undo step holds a setting's text, not its
// file's, so each text it carries is checked as the document it was part of:
// set at its address.
function configChangeProblem(change: ConfigChange): string | null {
  for (const text of textsOf(change)) {
    const problem = configTextProblem(placedAt(change.at, text));
    if (problem !== null) return problem;
  }
  return null;
}

// `text` as the document holding it at `at`. Each value ends its line, so a
// comment closing it cannot swallow the brace after it.
const placedAt = (at: Address, text: string): string =>
  at.reduceRight((inner, key) => `{${JSON.stringify(key)}: ${inner}\n}`, text);

function configProblem({ chain, plugins }: ConfigSnapshot): string | null {
  for (const { content, listed } of chain) {
    if (content.kind === "text") {
      const problem = configTextProblem(content.text);
      if (problem !== null) return problem;
    }
    for (const { definition } of Object.values(listed)) {
      if (definition.kind !== "text") continue;
      const problem = configTextProblem(definition.text);
      if (problem !== null) return problem;
    }
  }
  for (const { definition } of plugins) {
    if (definition.kind !== "text") continue;
    const problem = configTextProblem(definition.text);
    if (problem !== null) return problem;
  }
  return null;
}

// [LAW:single-enforcer] Every input kind has one export disposition. The
// check reads the checked renderer input, never the host's environment book.
export function recordingInputProblem({
  event,
  handed,
}: EventInput): string | null {
  for (const { stored } of handed) {
    const problem = storedProblem(stored);
    if (problem !== null) return problem;
  }
  return eventProblem(event);
}

function eventProblem(event: Event): string | null {
  switch (event.kind) {
    case "start":
      for (const { context, worldState } of event.sessions) {
        const problem = worldProblem(worldState) ?? contextProblem(context);
        if (problem !== null) return problem;
      }
      for (const { config, retained } of event.configs) {
        const problem =
          configProblem(config) ??
          (typeof retained === "object" ? configProblem(retained) : null);
        if (problem !== null) return problem;
      }
      return null;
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
  for (const write of output.stored) {
    if (write.store !== "edit" || write.value === null) continue;
    const problem = storedProblem({ edit: write.value });
    if (problem !== null) return problem;
  }
  return output.effects.some(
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
    : null;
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

// [LAW:effects-at-boundaries] Refuse unproven historical values at export,
// when all their original text is still private. Replay needs a handed
// session whole: its picks, its config layer's text, both sides of its
// history's changes, the menu values of its visits, and its open edit with
// the config it pinned, the files and keys it wrote and its own steps.
// [LAW:single-enforcer] Each value is held to the one rule its kind has,
// wherever in the session it is held: a pick's, a config text's.
function storedProblem({
  picks = null,
  config = null,
  history = null,
  navigation = null,
  edit = null,
}: Partial<StoredSession>): string | null {
  // [LAW:carrying-cost] The bundled menu is built only for a session that
  // holds a value to judge by it.
  let judge: {
    readonly gate: Gate;
    readonly keys: ReadonlySet<string>;
    readonly unrestricted: Set<string>;
  } | null = null;
  const known = (key: string, value: string | null): boolean => {
    if (judge === null) {
      const bundled = synthesizeSettingsMenu(DEFAULT_DSL_CONFIG);
      const gate = makeStateKeyspace().gateFor(bundled);
      judge = {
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
    return value === null
      ? judge.keys.has(key)
      : knownPick(judge.gate, judge.unrestricted, key, value);
  };
  const visitsProblem = (held: StoredNavigation | null): string | null =>
    held !== null &&
    !held.visits.every(({ from, to }) =>
      [...from, ...to].every(({ key, value }) => known(key, value)),
    )
      ? UNKNOWN_SESSION_STATE
      : null;
  const historyProblem = ({ past, future }: SessionHistory): string | null => {
    for (const steps of [past, future])
      for (const step of steps)
        for (const change of step) {
          if (change.kind === "session") {
            if (!known(change.key, change.before)) return UNKNOWN_SESSION_STATE;
            if (!known(change.key, change.after)) return UNKNOWN_SESSION_STATE;
          } else
            for (const configChange of change.changes) {
              const problem = configChangeProblem(configChange);
              if (problem !== null)
                return `${problem} or record from a new session`;
            }
        }
    return null;
  };
  const editProblem = (open: StoredEdit): string | null => {
    // [LAW:single-enforcer] A guarded draft exports both sides of its write.
    if (
      !open.writes.every(
        ({ key, before, value }) =>
          (before === undefined || known(key, before)) && known(key, value),
      )
    )
      return UNKNOWN_SESSION_STATE;
    for (const { text } of open.files) {
      const problem = text === null ? null : configTextProblem(text);
      if (problem !== null) return problem;
    }
    return (
      configProblem(open.base) ??
      historyProblem(open.history) ??
      visitsProblem(open.navigation)
    );
  };
  if (
    picks !== null &&
    !Object.entries(picks).every(([key, value]) => known(key, value))
  )
    return UNKNOWN_SESSION_STATE;
  return (
    (config === null ? null : configTextProblem(config)) ??
    (history === null ? null : historyProblem(history)) ??
    visitsProblem(navigation) ??
    (edit === null ? null : editProblem(edit))
  );
}
