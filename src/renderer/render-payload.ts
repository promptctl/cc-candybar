import type { ZonedCalendar } from "../utils/calendar.js";
// [LAW:single-enforcer] The single place where the daemon assembles every
// data field the DSL templates can read. The output of this function — the
// view's payload (`composePayload`) — is what a session view's inputs derive from
// (`bindView`, src/dsl/parts.ts), and every `kind: "input"` variable in the
// default DSL config resolves its `path` against exactly this shape.
//
// [LAW:dataflow-not-control-flow] Variability lives in the values flowing
// through here, not in hand-coded branches. Every provider runs for every
// session, whatever the config's layout reads, so what a session is shown
// never changes what is read for it. Templates use `when` predicates and
// inline guards on the resulting values to decide what renders.
//
// [LAW:one-source-of-truth] `RenderPayload` is the contract between the
// daemon's data-provider fleet and the DSL config's input declarations. The
// default config in `src/config/default-dsl-config.ts` declares input paths
// that mirror this shape; user configs MUST agree (a path that doesn't
// resolve falls back to the variable's declared default).

import { paneHint } from "../tmux-hint.js";
import type { HistoryDepth } from "./settings-history";
import type { CheckoutLocation } from "../utils/git-root.js";
import {
  launcherFollows,
  type ClientHints,
} from "../daemon/foundations/protocol.js";
import {
  DEFAULT_TERMINAL_WIDTH,
  type BuildLineOptions,
} from "../render/strip.js";
import { applyStatuslineReserve } from "../utils/terminal-width.js";
import { agentOf } from "../agents/registry.js";
import { restartTarget, type RestartTarget } from "../agents/restart-target.js";
import { resumeLineOf } from "../agents/launch.js";
import { candybarCommandOf } from "../package-layout.js";
import type { DrawFact } from "../config/payload-inputs.js";
import type { SettingName } from "../config/setting-projections.js";
import type { EffectiveName } from "../config/globals-fields.js";
import {
  publishEffective,
  type EffectiveInputsOf,
  type EffectiveGlobals,
} from "../config/effective-globals.js";
import type { LaneFeeds, Renderer } from "../config/lanes.js";
import { showsStatusline } from "../agents/types.js";
import {
  PLUGIN_SCOPES,
  type PluginScope,
} from "../config/loader/plugin-scope.js";
import {
  prOfHead,
  trackingOf,
  type GitRead,
  type PrFieldTypes,
  type PullRequest,
  type Tracking,
} from "../segments/git.js";
import {
  ABSENT,
  failed,
  isPending,
  ok,
  PENDING,
  type Outcome,
  type Pending,
  type Reading,
} from "../utils/outcome.js";
import { isBundledPreset } from "./bundled-presets.js";
import {
  type SpeedObservation,
  type SpeedSample,
  type TodayFacts,
  UNREAD_RUN,
  type DisplayFacts,
  type WorldState,
  type SourceValue,
} from "../facts/world-state.js";
import { projectToday } from "../daemon/foundations/today-facts.js";
import { contextOver } from "../segments/context.js";
import { metricsOver } from "../segments/metrics.js";
import { usageOver } from "../segments/session.js";
import type { ActivityInfo, ToolTally } from "../segments/activity.js";
import {
  autoCompactControls,
  type AutoCompactControls,
  type AutoCompactWindow,
} from "../segments/autocompact.js";
import {
  FAMILY_NAMES,
  type FamilyName,
  type GlobalField,
  VALUED_FIELDS,
  type ValuedField,
  type ValuedGlobals,
} from "../config/globals-fields.js";
import { type Instant } from "../utils/instant.js";
import type { Fact } from "../facts/fact.js";
import type { JsonValue } from "../var-system/types.js";
import type { SourceRun } from "../var-system/sources.js";
import type { ViewFacts } from "../renderer-interface/request-context";
import type { SessionId } from "../daemon/foundations/session-id.js";
import type { SessionSighting } from "../daemon/foundations/session-sighting.js";
import type { FailedSource } from "../renderer-interface/trouble.js";
import type { LayerRole } from "../config/layer-role.js";

// The resolved globals as the options drawDsl's joiner and cells read (its
// selection takes its config values from the same resolution).
// [LAW:one-source-of-truth] Shared options let a field added to EffectiveGlobals reach every
// renderer at once and no caller can leave one out — a hand copy of this
// projection drops whichever field it forgets.

// What can draw a session's bar, as its payload carries it: the host's
// observations of its displays and what its hints say of the attach launcher.
// `statusline` is whether the session's agent shows its statusline, and
// `declaredRenderer` the one its lane is declared for (DrawInputs).
export type PayloadDisplays = DisplayFacts & {
  readonly attached: boolean;
  readonly relaunchPid?: number;
  readonly statusline: boolean;
  readonly declaredRenderer: Renderer;
};

// [LAW:one-source-of-truth] Whether a session's agent shows its statusline,
// read off its definition: what the payload says, and what the session's lane
// is declared by.
export const statuslineShown = (
  sighting: Pick<SessionSighting, "agent">,
): boolean => showsStatusline(agentOf(sighting.agent).client);

export function renderOptionsOf(
  effective: EffectiveGlobals,
  width: number,
): BuildLineOptions {
  return {
    endcaps: effective.endcaps,
    separator: effective.separator,
    colorCompatibility: effective.colorCompatibility,
    wrap: effective.autoWrap,
    padding: effective.padding,
    width,
  };
}

// [LAW:types-are-the-program] Every valued global as the payload carries it:
// `<field>.effective`, the value the render resolved, typed by its row
// (src/config/globals-fields.ts) — so a setting declared there is published
// with no edit here. `theme`, `style` and `effect` are not valued fields:
// the payload never carries them, since a rule may decide them; a read of
// their `.effective` is answered by the view's slot (src/dsl/parts.ts).
export type ValuedInputs = EffectiveInputsOf<ValuedField, ValuedGlobals>;

// The `.effective` inputs a render reads back — the resolved globals, as the
// payload fields a settings label or a carousel reads.
// [LAW:one-source-of-truth] All labels read the same projection of the effective globals.
export type EffectiveInputs = ValuedInputs & Pick<RenderPayload, "preset">;

// [LAW:one-source-of-truth] Every valued global's `.effective`, read off the
// resolution: a draw's payload never states one the resolution does not.
export const valuedInputs = (
  effective: Pick<EffectiveGlobals, ValuedField>,
): ValuedInputs => publishEffective(VALUED_FIELDS, effective);

export function effectiveInputs(effective: EffectiveGlobals): EffectiveInputs {
  return {
    ...valuedInputs(effective),
    preset: {
      effective: effective.preset,
      customized: effective.presetCustomized,
      bundled: isBundledPreset(effective.preset),
    },
  };
}

// ─── Augmented payload shape ─────────────────────────────────────────────────

// [LAW:types-are-the-program] The RenderPayload carries the hook's fields as
// Claude Code sent them, its checked core typed, with daemon-computed fields.
// The new keys are all OPTIONAL on the type because
// individual provider failures (no transcript, no git repo, no tmux) leave
// their slots null/missing — and the DSL templates handle absence via
// `when`/inline guards, never by branching in this code.
// [LAW:types-are-the-program] `P` is how a field a source answers says "not
// answered yet": a draw takes every value as it stands, so a payload drawn
// from may carry `Pending` (`DrawnPayload`); `RenderPayload` (`P = never`) is
// the shape that carries none.
export interface RenderPayloadOf<P>
  extends Pick<CheckedHookData, HookPayloadKey>, ValuedInputs {
  // env-style values surfaced as paths so the DSL can read them via `input`
  // alongside the rest of the payload. (`kind: "env"` is also available for
  // arbitrary env-var lookups in user configs.)
  readonly home?: string;
  // Where the session's directory sits in its repository, as the host read it.
  readonly location?: CheckoutLocation;

  // ─── Daemon-computed augmentations ───────────────────────────────────────
  // The provider's null/absent return becomes a missing field; the DSL's
  // input-var fallback chain fills in the default.

  readonly git?: GitPayloadOf<P> | P;
  // [LAW:one-source-of-truth] The tmux pane this session's reported
  // environment names (ClientHints.tmux) — the same hint a `slash` click types into, so
  // `slash.unavailable`, derived from it, withholds a slash click exactly
  // where it has no pane to reach. Missing when the session is not in tmux;
  // the detached daemon's own environment is never consulted.
  // `session` is that pane's session name.
  readonly tmux?: { readonly pane: string; readonly session?: string | P };
  // [LAW:one-source-of-truth] What can draw this session's bar: what the host
  // observes of its displays (WorldState.displays), and whether the attach
  // launcher follows it, from the request's hints. The settings menu offers a
  // renderer by them.
  readonly displays: PayloadDisplays;
  // [LAW:types-are-the-program] REQUIRED: every payload carries the object,
  // and the fields INSIDE it carry the real optionality — the name and the
  // user each a source of their own (src/daemon/cache/host-identity.ts), `ssh` the
  // session's hint. See HostPayloadOf.
  readonly host: HostPayloadOf<P>;
  // `theme.effective`, `style.effective` and `effect.effective` are
  // deliberately NOT fields here. They are the selections whose config rung may
  // hold an EXPRESSION, so each fold finishes in the view, whose slots
  // answer `theme`, `style` and `effect: { effective }` from the selections
  // it was bound with. ONE producer per field, so the name a label displays and
  // the palette the bar actually wears cannot disagree
  // [LAW:one-source-of-truth]. `EffectiveGlobals` above carries the SELECTIONS
  // that render resolves.
  // [LAW:one-type-per-behavior] The daemon-resolved effective PRESET name —
  // effectivePresetName(sessionState.preset, globals.preset, presets) — theme
  // and style's twin one level up: the SAME name that selected the layout this
  // render walked and the globals it rendered with, surfaced so a preset
  // trigger's label can never claim an arrangement the bar is not in.
  // [LAW:one-source-of-truth] `customized` rides
  // alongside `effective` rather than as a sibling top-level field, mirroring
  // the shape a `when`-gated status segment reads (`.preset.customized`)
  // beside the trigger's own `.preset.effective` label. Required for the
  // same reason as `effective`: resolved unconditionally per render from
  // the render cache's authoredRoots, never absent.
  // `bundled` says whether the bundled default declares that preset — false
  // exactly for a preset the user authored, the only kind the settings menu's
  // `🚮` deletes.
  readonly preset: {
    readonly effective: string;
    readonly customized: boolean;
    readonly bundled: boolean;
  };
  // The valued globals (ValuedInputs, which this interface extends) are
  // theme/style's twins over the remaining persistable globals, each REQUIRED and unconditionally
  // present for the same reason: the daemon already resolves the value for
  // BuildLineOptions every render, and this is that exact value, so a
  // trigger's "current selection" highlight and the render it describes
  // trace to one resolution. Each is narrowed to its row's own type rather
  // than widened to `string`, so a downstream `switch` gets exhaustiveness.
  // What each lane of this session's frames is doing — its subscribers, the
  // frames that went out to it in the last second, whether the pane is on a
  // screen — read by the lane's toggle (src/config/settings-menu.ts).
  readonly feeds: LaneFeeds;
  // [LAW:one-source-of-truth] How many steps this session's settings history
  // can undo and redo (src/renderer/settings-history.ts), read from the history
  // itself every render, so the menu's `↶`/`↷` exist exactly while there is
  // something to step. Required: the daemon always holds a history, empty is
  // `{ undo: 0, redo: 0 }`.
  readonly history: HistoryDepth;
  // How many steps this session's back history holds
  // (src/renderer/navigation-history.ts), so the bar's `◁` shows exactly while
  // there is somewhere to go back to.
  readonly navigation: { readonly back: number };
  // [LAW:one-source-of-truth] How many settings this session has picked that
  // the config file does not already resolve to — the drafts a `save` writes
  // (src/renderer/setting-drafts.ts), derived every render so the menu's
  // `💾 save N` exists exactly while there is something to save.
  readonly unsaved: number;
  // [LAW:one-source-of-truth] How many settings the session level holds:
  // what a `revert` drops (SessionStateReader.picked), so the menu's
  // `↩ revert` exists exactly while there is something to drop. A pick equal
  // to what the files give is held, and pins it, though no save writes it.
  readonly picked: number;
  // Per setting, whether its reset would change anything: it has a draft, or
  // the config file holds a value at a layer a reset clears (settingCounts
  // over fileHeldSettings, src/renderer/setting-drafts.ts). Total over SETTINGS,
  // so each control's `↺`, each tab's `•`, and the menu's `⟲` show exactly
  // while they would do something.
  readonly resettable: Readonly<Record<EffectiveName<SettingName>, boolean>>;
  // Whether saving the look this session draws as the active theme's default
  // would change it (themeDefaultSave, src/renderer/setting-drafts.ts), and, when
  // it would, the theme the save writes — so the menu's `⤓ default for
  // <theme>` shows exactly while a save would change something and names the
  // theme its click writes. Never under a rule-chosen theme: there is no name.
  readonly themeDefault:
    | { readonly differs: false }
    | { readonly differs: true; readonly theme: string };
  // The config file this session's saves and resets edit (the render cache
  // entry's home); absent while that file does not exist, so the menu's
  // `↗ config` shows exactly while there is a file to open.
  readonly configPath?: string;
  // Per role, whether this session's chain can write that layer, so the
  // save cell offers exactly the layers a click there would write.
  readonly layers: Readonly<Record<LayerRole, boolean>>;
  // Why a new preset cannot be saved here, "" where it can: what withholds
  // the menu's `+ preset`.
  readonly presetSave: string;
  // The shell command that resumes this session (resumeLineOf,
  // src/agents/launch.ts) — what the menu's `⎘ resume` copies: its
  // conversation continued, or its agent started afresh before it has one.
  // Absent for an agent cc-candybar cannot start, and for a conversation its
  // agent cannot continue.
  readonly resumeCommand?: string;
  // The `cc-candybar` of the client that drew this session, beside the bundle
  // the client reports, so a `launch` starts the candybar this person
  // installed. Absent when the request carries no client hint.
  readonly candybarBin?: string;
  // The width the bar is drawn to (`renderWidth`): the client's measure less
  // the agent's statusline reserve.
  readonly term: { readonly cols: number };

  // Usage-family. Each provider returns null when it has no data (no
  // transcript yet, no rate-limit window active, etc.); we drop the field
  // rather than emit zeros, so an unconfigured user sees their declared
  // `default`. Individual fields inside each sub-object are ALSO optional —
  // "we have a metrics object but messageCount couldn't be computed" is
  // representable distinct from "metrics object zeroed because we had to
  // satisfy a non-optional type." Absence flows through an input's
  // fallback chain (which writes both the default value AND a last_error)
  // exactly like a missing top-level field.
  readonly session?: SessionPayload | P;
  readonly today?: TodayPayload | P;
  readonly burn?: BurnPayload | P;
  readonly speed?: SpeedPayload | P;
  readonly block?: BlockPayload;
  readonly weekly?: WeeklyPayload;
  readonly cache?: CachePayload | P;
  readonly context?: ContextPayload | P;
  readonly metrics?: MetricsPayload | P;
  // The one non-quantity family: what Claude is DOING.
  readonly activity?: ActivityPayload | P;
  // Claude Code's auto-compact window, as its `/autocompact` last wrote it.
  readonly autocompact?: AutoCompactPayload | P;
  // [LAW:types-are-the-program] Each plugin source the session subscribes to, by
  // scope, plugin then source — `.plugins.<plugin>.<source>` for an installed
  // plugin, `.repo.<plugin>.<source>` for a repository's, the source
  // variable's own name — as the managed storage owner read the session's
  // file: ok, absent or failed, or not answered yet. Required: a payload
  // builder that leaves the sources out does not compile (`projectSources`).
  readonly plugins: SourcesPayload<P>;
  readonly repo: SourcesPayload<P>;
}

// The hook's fields the payload's type names: those the checkpoint checked.
type HookPayloadKey = "session_id" | "transcript_path" | "cwd" | "workspace";

// [LAW:one-source-of-truth] The payload names the daemon answers, checked
// against the payload's type. The daemon's answer at one of them is the only
// answer: where it has none the name is absent, never the hook's field of
// the same name.
// [LAW:types-are-the-program] One root per input. A family named
// "speed", for example, would shadow the payload's token rates.
type ReservedRoot = keyof RenderPayload | GlobalField | SettingName | DrawFact;
const DAEMON_KEYS: ReadonlySet<string> = new Set([
  ...Object.keys({
    home: true,
    location: true,
    git: true,
    tmux: true,
    displays: true,
    host: true,
    preset: true,
    feeds: true,
    history: true,
    navigation: true,
    unsaved: true,
    picked: true,
    resettable: true,
    themeDefault: true,
    configPath: true,
    layers: true,
    presetSave: true,
    resumeCommand: true,
    candybarBin: true,
    term: true,
    session: true,
    today: true,
    burn: true,
    speed: true,
    block: true,
    weekly: true,
    cache: true,
    context: true,
    metrics: true,
    activity: true,
    autocompact: true,
    plugins: true,
    repo: true,
  } satisfies Record<
    Exclude<keyof RenderPayload, HookPayloadKey | ValuedField>,
    true
  >),
  ...VALUED_FIELDS,
  ...(FAMILY_NAMES satisfies ReadonlyArray<Exclude<FamilyName, ReservedRoot>>),
]);

// [LAW:locality-or-seam] Template-facing hook shape projected once at the
// payload boundary from a sighting and its unread raw `fields` bag. Daemon and
// renderer core code never see this type; only template payload assembly does.
interface CheckedHookData {
  readonly session_id: SessionId;
  readonly transcript_path: string;
  readonly cwd: string;
  // The model, `{ id, display_name, ... }`, is carried in the index:
  // absent while the agent has no model chosen.
  readonly workspace: {
    readonly current_dir: string;
    readonly project_dir: string;
    readonly added_dirs: readonly string[];
    readonly [field: string]: JsonValue;
  };
  readonly [field: string]: JsonValue;
}

function isJsonRecord(
  value: JsonValue | undefined,
): value is Readonly<Record<string, JsonValue>> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

// [LAW:types-are-the-program] Project template-facing hook fields once at the
// payload boundary: sighting owns identity, transcript, model id/name, and
// workspace dirs; optional extra fields from sighting.fields are narrowed
// before spreading so untyped wire values cannot corrupt payload structure.
function hookFieldsOf(sighting: SessionSighting): CheckedHookData {
  const fields = sighting.fields ?? {};
  const rawModel = isJsonRecord(fields.model) ? fields.model : undefined;
  const rawWorkspace = isJsonRecord(fields.workspace)
    ? fields.workspace
    : undefined;
  const rawEffort = isJsonRecord(fields.effort) ? fields.effort : undefined;
  // [LAW:one-source-of-truth] The effort level and session name are the
  // sighting's facts, each agent's profile having read them under its own
  // spelling; templates read them at Claude Code's paths, the payload's
  // vocabulary.
  const effortLevel = sighting.facts?.effortLevel;
  const sessionName = sighting.facts?.sessionName;
  const passthrough: Record<string, JsonValue> = Object.fromEntries(
    Object.entries(fields).filter(([key]) => !DAEMON_KEYS.has(key)),
  );
  return {
    ...passthrough,
    ...((rawEffort !== undefined || effortLevel !== undefined) && {
      effort: {
        ...rawEffort,
        ...(effortLevel !== undefined && { level: effortLevel }),
      },
    }),
    ...(sessionName !== undefined && { session_name: sessionName }),
    session_id: sighting.sessionId,
    transcript_path: sighting.transcript?.path ?? "",
    cwd:
      typeof fields.cwd === "string"
        ? fields.cwd
        : sighting.workspace.currentDir,
    ...(sighting.model !== undefined && {
      model: {
        ...rawModel,
        id: sighting.model.id,
        display_name: sighting.model.displayName,
      },
    }),
    workspace: {
      ...rawWorkspace,
      current_dir: sighting.workspace.currentDir,
      project_dir: sighting.workspace.projectDir,
      added_dirs: sighting.workspace.addedDirs,
    },
  };
}

// The readings of a view's sources, nested by plugin and source.
export type SourcesPayload<P> = Readonly<
  Record<string, Readonly<Record<string, Outcome<JsonValue> | P>>>
>;

// What a request is answered from: every source answered.
export type RenderPayload = RenderPayloadOf<never>;
// What a frame draws: every value as it stands.
export type DrawnPayload = RenderPayloadOf<Pending>;
// [LAW:types-are-the-program] What a view keeps of it: everything but the
// facts of the draw's own instant (DRAW_PROJECTIONS, which each draw hands
// its binding), so no stored value moves with the clock.
export type ViewPayload = Omit<DrawnPayload, "feeds" | "today">;
// The control's facts (src/segments/autocompact.ts) — or the refusal that the
// settings file could not be read, carried as text, so the control says why
// it cannot show the window.
export type AutoCompactPayload =
  | AutoCompactControls
  | { readonly error: string };

// Flattened projection of GitInfo: every field shape the parity bindings
// reference. [LAW:one-type-per-behavior] Same absence policy as
// MetricsPayload: every field can independently be absent (not requested,
// genuinely none, or its fetch failed), and absence is PRESERVED — the DSL
// input fallback chain emits the declared `default` and records a
// `last_error` per field. The old coerce-to-''/0 shim erased the distinction
// between "no stashes" and "stash count unknown because git failed".
export type GitPayloadOf<P> = GitFacts & (PrPayload | PrPendingOf<P>);
export type GitPayload = GitPayloadOf<never>;

interface GitFacts {
  readonly repoName?: string;
  // The repo's browsable web page (an https/http URL, credentials stripped),
  // derived from the same remotes read `repoName` is. Missing = the repo has no
  // remote a browser can open, so a template gates its link on `ne … ""`.
  readonly repoUrl?: string;
  readonly branch?: string;
  readonly sha?: string;
  readonly ahead?: number;
  readonly behind?: number;
  readonly staged?: number;
  readonly unstaged?: number;
  readonly untracked?: number;
  readonly conflicts?: number;
  readonly upstream?: string;
  // Present whenever `upstream` was read, so a template can tell a branch
  // level with its upstream (`tracked`, ahead and behind 0) from one whose
  // ahead/behind are missing because it has no upstream or it is `gone`.
  readonly tracking?: Tracking;
  readonly stash?: number;
  readonly status?: string;
  readonly operation?: string;
  // The last commit's committer date, epoch seconds — an instant, like
  // `block.resetsAt`, so a frame drawn after the read that stored it reads its
  // age against its own instant (the bundled `git.timeSinceCommit`).
  readonly committedAt?: number;
}

// Forge PR/MR. [LAW:no-silent-failure] Unlike every other git field (where
// `failed` collapses to a missing key), the PR's failure is surfaced as
// `prError` so the segment can render a VISIBLY DISTINCT marker — a forge
// outage must not look like "no PR". [LAW:types-are-the-program] The four
// arms of `BranchPr`, flat because templates read `.git.prState` and the rest,
// and exclusive because every field outside an arm is `never` there: the
// branch's PR (prNumber/prState/prUrl), lookup failed (prError), an earlier
// PR of the branch's name (prEarlier — its state, no click target, since it is
// not this work's), and no PR (all absent → segment when-gated off).
type PrArm<K extends keyof PrFieldTypes> = {
  readonly [F in K]: PrFieldTypes[F];
} & { readonly [F in Exclude<keyof PrFieldTypes, K>]?: never };
export type PrPayload =
  | PrArm<"prNumber" | "prState" | "prUrl">
  | PrArm<"prError">
  | PrArm<"prEarlier">
  | PrArm<never>;
// The branch's PR not answered yet (a key just moved): every field a template
// reads of it is `P`, so the rest of git draws as it stands.
type PrPendingOf<P> = { readonly [F in keyof PrFieldTypes]: P };

// The render event's `pr=`: the branch's PR state, `failed` when the forge
// could not say, `earlier-<state>` when its PR was an older use of the
// branch's name, `pending` when the PR is not answered yet, `-` when the
// payload carries none (no repository, or no PR).
export function prFactOf(
  git: GitPayloadOf<Pending> | Pending | undefined,
): string {
  if (isPending(git)) return "pending";
  const { prState, prError, prEarlier } = git ?? {};
  if (isPending(prState)) return "pending";
  if (prState !== undefined) return prState;
  if (prError !== undefined) return "failed";
  if (prEarlier !== undefined) return `earlier-${String(prEarlier)}`;
  return "-";
}

// Which machine this session is on, and whether the user got here over the
// network. The two halves have DIFFERENT provenance and that is the whole
// design ([LAW:one-source-of-truth]):
//
//   • `name`/`user` are MACHINE facts. Client and daemon are the same machine
//     by construction — the socket path is UID-derived and the pid mutex is
//     per-user — so the daemon reading them directly cannot drift from what
//     the client would have reported. Sending them over the wire would buy
//     nothing and add a second source.
//   • `ssh` is a SESSION fact and is the exact opposite: one daemon serves a
//     local session and an SSH session simultaneously, so the daemon's own env
//     answers for whichever shell spawned it. It can ONLY come from the
//     environment the session's client reported. This is the same reasoning
//     that makes `globals.colorCompatibility: "auto"` deliberately
//     unrepresentable.
//
// [LAW:no-silent-failure] `name` and `user` are optional because each can
// genuinely be unknown, and absence is preserved rather than defaulted here:
// `user` when the uid has no passwd entry. It travels as a missing key to the
// DSL input-fallback chain, which emits the declared default AND records a
// `last_error` that `cc-candybar vars` surfaces. `ssh` is always known: the
// session's environment answers it.
export interface HostPayloadOf<P> {
  // The SHORT hostname — `os.hostname()` up to the first dot, the same
  // projection zsh's `%m` makes. A statusbar cell identifies a machine to a
  // human; the FQDN is a network address, a different fact, and a separate
  // field the day something needs it.
  readonly name?: string | P;
  // The EFFECTIVE username from the passwd database, not `$USER`. The env var
  // is a map that drifts (su/sudo leave it stale); the passwd entry for the
  // running uid is the territory. Matches zsh's `%n`.
  readonly user?: string | P;
  readonly ssh: boolean;
}

// `unpriced` counts the responses `cost` leaves out, having no price: a cost
// with any is a lower bound.
export interface SessionPayload {
  readonly cost?: number;
  readonly unpriced?: number;
  readonly tokens?: number;
}

export interface TodayPayload {
  readonly cost?: number;
  readonly unpriced?: number;
  readonly tokens?: number;
}

// [LAW:one-type-per-behavior] The burn rate is the session's spend velocity —
// dollars per wall-clock hour — a derivative of the same cost the `session`
// segment totals, so it is its own concept, not a field bolted onto the
// totals. Optional because a too-young session yields no honest rate
// ([LAW:no-silent-failure] — absence over a single-turn artifact).
export interface BurnPayload {
  readonly costPerHour?: number;
}

// [LAW:one-type-per-behavior] Token throughput for the active turn — tokens per
// second on each of three lanes (prompt-side input, generated output, their
// total). Each lane is INDEPENDENTLY optional: during streaming `output` moves
// while `input` (fixed at turn start) is idle, so an absent `input` rate beside a
// live `output` rate is the honest shape, not a zero. Absence (nothing measured
// yet this turn, or no turn open) travels as a missing field to the -1 default,
// which the `formatSpeed` helper reads as "—". [LAW:no-silent-failure]
export interface SpeedPayload {
  readonly input?: number;
  readonly output?: number;
  readonly total?: number;
  // [LAW:one-type-per-behavior] The recent burn-rate trend: a delimited series
  // of total-lane tok/s over the store's sample ring, for the `sparkline` helper.
  // It rides the speed lane because it folds from the SAME observation the three
  // instantaneous rates do, but it is INDEPENDENTLY optional — a session that
  // burst then went idle has no current rate yet still has a history to draw. It
  // travels as a string because a series cannot cross the scalar var-system seam;
  // the helper decodes it. Absent (no measurable pair inside a turn) → missing → "".
  readonly history?: string;
}

// A rate-limit window's facts as Claude Code reported them: how much of it is
// used, and the instant it resets. What they say relative to now — the reset
// countdown, the ETA to the cap — is the draw's to compute against its own
// instant (`minutesUntilReset`, `etaMinutes`), never a stored value a frame
// drawn later would read stale.
export interface BlockPayload {
  readonly nativeUtilization: number;
  readonly resetsAt: number;
}

export interface WeeklyPayload {
  readonly percentage: number;
  readonly resetsAt: number;
}

// Prompt-cache warmth. One field — the epoch-seconds expiry instant —
// mirroring block/weekly `resetsAt` so the DSL composes the countdown via
// `minutesUntilReset`. Absent when no cache-bearing transcript entry exists.
export interface CachePayload {
  readonly expiresAt: number;
}

// The share of a window is absent for a session whose agent states none.
export interface ContextPayload {
  readonly totalTokens: number;
  readonly contextLeft?: number;
  readonly maxTokens?: number;
}

// [LAW:types-are-the-program] Each metrics field can independently be absent
// (transcript missing, cost block absent, response-time math undefined). The
// optional fields make "no data for this dimension" distinguishable from
// "real zero" — the DSL input fallback chain emits the declared `default`
// for absent fields and records a `last_error` (`cc-candybar vars` surfaces it).
// A coerce-to-zero shim here would erase that distinction.
export interface MetricsPayload {
  readonly lastResponseTime?: number;
  readonly responseTime?: number;
  readonly sessionDuration?: number;
  readonly messageCount?: number;
  readonly nonPrompts?: number;
  readonly linesAdded?: number;
  readonly linesRemoved?: number;
}

// [LAW:types-are-the-program] The activity family, absent whenever there is
// nothing real to say — `todo` when no list exists, `tool` when nothing has run
// this turn, `command` when the turn opened with plain text. The same
// drop-the-field-rather-than-emit-zeros policy as every family above, so an
// author sees their declared `default`.
export interface ActivityPayload {
  readonly command?: string;
  readonly todo?: ActivityTodoPayload;
  readonly tool?: ActivityToolPayload;
}

// `total`/`completed` are the whole list; `position`/`active` describe the ONE
// item in progress and are absent together when none is (a list that is all
// pending, or all complete). `completed` is what tells those two apart, which is
// why it rides alongside rather than being inferred from `position`.
export interface ActivityTodoPayload {
  readonly total: number;
  readonly completed: number;
  readonly position?: number;
  readonly active?: string;
}

// [LAW:series-crosses-var-seam-as-string, in this repo's terms] A VarValue is a
// scalar, so a tally crosses as `"Bash:3,Read:1"` — the SAME
// `"<name>:<count>"` spelling `cascade` and `gauge` stops already use, which
// sprig's `splitList` reads back into a real list inside a template. Both fields
// carry one encoding, so one helper renders either.
export interface ActivityToolPayload {
  readonly running?: string;
  readonly done?: string;
}

// ─── Spend and throughput projections (pure) ──────────────────────────────────
//
// [LAW:effects-at-boundaries] The math is pure — cost, duration and token
// samples in; rates out. These stay testable in isolation.

// Under a minute of session wall-clock, $/hr is dominated by a single turn
// rather than a sustained burn.
const MIN_BURN_SECONDS = 60;

// tok/s is a delta between two successive samples. The wall-time between them
// must clear a tiny floor (the clock has to have advanced — below it the rate
// is divide-by-near-zero noise) → no reading rather than a misleading number.
// [LAW:no-silent-failure] No ceiling: whether an interval holds idle time is
// the turn's to say (`turnIntervals`), and a long generation is still one.
const MIN_SPEED_SAMPLE_MS = 50;

/**
 * Session spend rate in dollars per hour: cost over wall-clock duration.
 * Returns undefined under a wall-clock floor where the rate is a single-turn
 * artifact, not a sustained burn. A real $0 over enough time is a true 0/hr,
 * not absence. [LAW:no-silent-failure]
 */
export function projectCostPerHour(
  cost: number,
  durationSeconds: number,
): number | undefined {
  if (durationSeconds < MIN_BURN_SECONDS) return undefined;
  return (cost * 3600) / durationSeconds;
}

/**
 * Instantaneous tokens-per-second between two successive samples of one
 * cumulative token count. Returns undefined when the samples are too close to
 * time (see the floor constant) or when the count did not advance (a flat count
 * carries no throughput to report). A real positive rate is always >= 0, so
 * callers use -1 as the absence default — 0 tok/s never doubles as the "no
 * reading" marker. [LAW:no-silent-failure]
 */
export function projectTokensPerSecond(
  prevTokens: number,
  prevMs: number,
  curTokens: number,
  nowMs: number,
): number | undefined {
  const deltaMs = nowMs - prevMs;
  if (deltaMs < MIN_SPEED_SAMPLE_MS) return undefined;
  const deltaTokens = curTokens - prevTokens;
  if (deltaTokens <= 0) return undefined;
  return (deltaTokens * 1000) / deltaMs;
}

type Interval = readonly [prev: SpeedSample, cur: SpeedSample];

// [LAW:dataflow-not-control-flow] The intervals that are Claude's time: each
// adjacent pair whose earlier sample was taken while a turn was open, far
// enough apart to time. A pair after a closed turn spans the person's idle
// time, which is no throughput at all, so it is no interval of the rate.
function turnIntervals(samples: readonly SpeedSample[]): readonly Interval[] {
  return samples
    .slice(1)
    .map((cur, i): Interval => [samples[i]!, cur])
    .filter(
      ([prev, cur]) =>
        prev.turnOpen && cur.atMs - prev.atMs >= MIN_SPEED_SAMPLE_MS,
    );
}

// The samples of the turn in progress: the trailing run taken while a turn
// was open, so none once the last write closed it.
function openTurn(samples: readonly SpeedSample[]): readonly SpeedSample[] {
  let start = samples.length;
  while (start > 0 && samples[start - 1]!.turnOpen) start--;
  return samples.slice(start);
}

// [LAW:effects-at-boundaries] Pure fold of one speed observation into the
// payload's three rate lanes: the turn in progress's latest measured interval,
// since a write that carries no tokens (a tool's answer) times the tool, not
// Claude. No turn open, or nothing measured in it yet → undefined (the whole
// `speed` key is dropped); otherwise each lane that projects contributes its
// rate, each that doesn't is a missing field → the -1 default → "—".
function projectSpeed(obs: SpeedObservation): SpeedPayload | undefined {
  const intervals = turnIntervals(openTurn(obs.samples));
  for (let i = intervals.length - 1; i >= 0; i--) {
    const rates = intervalRates(intervals[i]!);
    if (rates !== undefined) return rates;
  }
  return undefined;
}

function intervalRates([prev, cur]: Interval): SpeedPayload | undefined {
  const input = projectTokensPerSecond(
    prev.input,
    prev.atMs,
    cur.input,
    cur.atMs,
  );
  const output = projectTokensPerSecond(
    prev.output,
    prev.atMs,
    cur.output,
    cur.atMs,
  );
  const total = projectTokensPerSecond(
    prev.total,
    prev.atMs,
    cur.total,
    cur.atMs,
  );
  if (input === undefined && output === undefined && total === undefined)
    return undefined;
  return {
    ...(input !== undefined && { input }),
    ...(output !== undefined && { output }),
    ...(total !== undefined && { total }),
  };
}

// [LAW:effects-at-boundaries] Pure fold of the observation's sample ring into the
// burn-rate history string: one total-lane tok/s per interval of a turn. One
// with no new tokens (a tool running) is a real ZERO-throughput interval, not
// absence — 0 is the honest value for "burned nothing here"
// ([LAW:no-silent-failure]). Idle time between turns, and samples too close to
// time, are no interval at all (`turnIntervals`), so they draw no bar that
// would read as activity. No interval ⇒ undefined (the whole field drops to
// the "" default).
function projectSpeedHistory(obs: SpeedObservation): string | undefined {
  const rates = turnIntervals(obs.samples).map(
    ([prev, cur]) =>
      projectTokensPerSecond(prev.total, prev.atMs, cur.total, cur.atMs) ?? 0,
  );
  if (rates.length === 0) return undefined;
  return rates.join(",");
}

// ─── Builder ─────────────────────────────────────────────────────────────────

export type SettingCounts = Pick<
  RenderPayload,
  "unsaved" | "resettable" | "themeDefault"
>;

// Facts about the config the session renders with: the save cell's counts
// (that config against the session's picks) and the home file's path,
// `null` while it does not exist.
export type ConfigFileFacts = SettingCounts & {
  readonly picked: number;
  readonly configPath: string | null;
  readonly layers: RenderPayload["layers"];
  readonly presetSave: RenderPayload["presetSave"];
};

// What a view's payload reads of its view besides the world state and the
// request: the plugin sources its config declares, every globals field a menu/stepper can persist, resolved ONCE per change of the
// session's picks (src/renderer/session-source.ts) and read by BOTH the draw AND
// these payload fields — so a trigger label can never disagree with what was
// drawn — the save cell's counts (src/renderer/setting-drafts.ts) with the
// config file they count against, and the depths of the session's histories.
export interface DrawInputs {
  readonly sources: readonly string[];
  readonly effective: EffectiveGlobals;
  // [LAW:one-source-of-truth] The renderer the session's lane is declared
  // for, which the whole bar decides whatever level `effective` is cut to.
  readonly declaredRenderer: Renderer;
  readonly configFacts: ConfigFileFacts;
  readonly history: HistoryDepth;
  readonly back: number;
}

// [LAW:one-source-of-truth] Usable columns from the client's measurement,
// else the width the agent reported in its payload, else the default, less
// the agent's own statusline gutter.
export function renderWidth(
  hints: Pick<ClientHints, "termCols">,
  sighting: Pick<SessionSighting, "agent" | "facts">,
): number {
  return applyStatuslineReserve(
    hints.termCols ?? sighting.facts?.terminalWidth ?? DEFAULT_TERMINAL_WIDTH,
    agentOf(sighting.agent),
  );
}

// [LAW:dataflow-not-control-flow] A value derived from several lanes is not
// answered while any of them is not.
function firstPending(
  ...lanes: ReadonlyArray<Reading<unknown>>
): Pending | undefined {
  return lanes.some((l) => l.kind === "pending") ? PENDING : undefined;
}

// `over` is the total fold of one lane's reading into its payload field:
// ok → its projection, absent or failed → undefined, pending → the payload's
// pending spelling. [LAW:no-silent-failure] A failed lane was logged by the
// refresh that failed, its owner's (src/utils/refresh-ledger.ts), so a
// payload derived from it logs nothing again.
function over<T, U>(
  reading: Reading<T>,
  project: (value: T) => U | undefined,
): U | Pending | undefined {
  switch (reading.kind) {
    case "pending":
      return PENDING;
    case "failed":
    case "absent":
      return undefined;
    case "ok":
      return project(reading.value);
  }
}
const identity = <T>(value: T): T => value;

// What a payload is composed from besides the document: the hook's
// instantaneous fields and the sections parsed from it, the client's hints
// and the user's home.
export type ComposeInputs = Pick<
  ViewFacts,
  "sighting" | "sections" | "location" | "hints"
> & {
  readonly home: string | undefined;
};

// [LAW:single-enforcer] The one place a fact's instant is dropped on the way to
// a template: the payload carries what the owners hold, never when it first
// differed, which only the document keeps.
const unstamped = <T>(fact: Fact<T>): Reading<T> => {
  switch (fact.kind) {
    case "pending":
      return fact;
    case "absent":
      return ABSENT;
    case "ok":
      return ok(fact.value);
    case "failed":
      return failed(fact.reason, fact.failedAt);
  }
};

// [LAW:one-source-of-truth] The one assembly of a view's payload: the facts
// document as its owners held it when it was stamped, a value not answered yet
// as pending — which the draw takes as its own outcome (the placement's
// loading cell). Performs no I/O, refreshes nothing and reads no instant, so
// the session's view keeps it as one computed over its turn
// (src/renderer/session-source.ts).
export function composePayload(
  facts: WorldState,
  inputs: ComposeInputs,
  draw: DrawInputs,
): ViewPayload {
  const { sighting, sections, hints } = inputs;
  const { effective, configFacts } = draw;
  const { configPath, ...settingCounts } = configFacts;
  const built = facts.builtins;
  // [LAW:one-source-of-truth] The hook's instantaneous fields are laid over
  // the document's transcript folds here, where the hook is: the document is
  // gathered from the session's locator and carries none of them.
  const lanes = {
    usage: usageOver(unstamped(built.session), sections.totalCostUsd),
    context: contextOver(
      unstamped(built.context),
      sections.contextWindow,
      agentOf(sighting.agent).contextWindow,
    ),
    metrics: metricsOver(unstamped(built.metrics), sections.costMetrics),
    activity: unstamped(built.activity),
    cache: unstamped(built.cache),
    speed: unstamped(built.speed),
    autoCompact: unstamped(built.autocompact),
    git: unstamped(built.git),
    pr: unstamped(built.pr),
    tmux: unstamped(built.tmux),
    hostName: unstamped(built.hostName),
    hostUser: unstamped(built.hostUser),
  };
  const valueOf = <T>(reading: Reading<T>): T | undefined =>
    reading.kind === "ok" ? reading.value : undefined;

  const tmuxPane = paneHint(hints.tmux);
  // Git, tmux and autocompact log their own failures — once per
  // refresh that failed (src/daemon/cache/git.ts, src/utils/keyed-source.ts,
  // src/daemon/cache/autocompact.ts): their values are stored, so
  // logging one here would repeat a failure on every render. Their failures
  // reach the payload as values.
  const git = over(lanes.git, (info) => projectGitInfo(info, lanes.pr));
  const tmuxValue = over(lanes.tmux, (tmux) => tmux.session);
  const hostName = over(lanes.hostName, identity);
  const hostUser = over(lanes.hostUser, identity);
  // The controls are capped to the model's context window, so they are not
  // answered while the window is not — unless the agent has no auto-compact
  // setting, when there is nothing to cap.
  const autoCompactValue =
    lanes.autoCompact.kind === "absent"
      ? undefined
      : (firstPending(lanes.context) ??
        projectAutoCompact(
          lanes.autoCompact,
          valueOf(lanes.context)?.window?.maxTokens,
        ));
  // [LAW:dataflow-not-control-flow] block.* and weekly.* read straight from
  // the hook's rate-limit windows; what they say relative to now is the
  // draw's (BlockPayload). A window that failed is said on the bar.
  const fiveHour = valueOf(sections.fiveHour);
  const sevenDay = valueOf(sections.sevenDay);
  // [LAW:dataflow-not-control-flow] Absent cost/duration yields no rate, never
  // a fabricated one, and a rate over a value not answered yet is not answered
  // either. Its two lanes' failures are theirs to report, below.
  const burn: BurnPayload | Pending | undefined =
    firstPending(lanes.usage, lanes.metrics) ??
    burnOf(valueOf(lanes.usage)?.cost, valueOf(lanes.metrics)?.sessionDuration);
  const speedPayload = over(lanes.speed, speedPayloadOf);
  // [LAW:types-are-the-program] Partial projections so absent provider data
  // travels as missing fields all the way to the inputs. Each provider's
  // null sub-fields become absent keys here; an input's fallback chain
  // fills in the declared DSL default and records a last_error per field.
  const sessionPayload = over(lanes.usage, (usage) =>
    pickNonNull({
      cost: usage.cost,
      unpriced: usage.unpriced,
      tokens: usage.tokens,
    }),
  );
  const metricsPayload = over(lanes.metrics, (metrics) =>
    pickNonNull({
      lastResponseTime: metrics.lastResponseTime,
      responseTime: metrics.responseTime,
      sessionDuration: metrics.sessionDuration,
      messageCount: metrics.messageCount,
      nonPrompts: metrics.nonPrompts,
      linesAdded: metrics.linesAdded,
      linesRemoved: metrics.linesRemoved,
    }),
  );
  const activityPayload = over(lanes.activity, projectActivity);
  const contextPayload = over(lanes.context, (context) => ({
    totalTokens: context.totalTokens,
    ...(context.window !== null && {
      contextLeft: context.window.contextLeftPercentage,
      maxTokens: context.window.maxTokens,
    }),
  }));
  const cachePayload = over(lanes.cache, (expiresAt) => ({
    expiresAt,
  }));

  // The supported hosts report POSIX paths. A backslash in one is data.
  const { home, location } = inputs;
  const resumeCommand = resumeLineOf(agentOf(sighting.agent), sighting);
  const bundle = hints.client?.bundle;
  // [LAW:dataflow-not-control-flow] Without the Mac keyboard no session here
  // can be restarted, so none is offered.
  const restart: RestartTarget = facts.displays.macKeyboard
    ? restartTarget({ hints, sighting })
    : { kind: "elsewhere" };

  const payload: ViewPayload = {
    ...hookFieldsOf(sighting),
    ...(home !== undefined && { home }),
    ...(git !== undefined && { git }),
    ...(location !== undefined && { location }),
    displays: {
      ...facts.displays,
      attached: launcherFollows(hints),
      ...(restart.kind === "restartable" && { relaunchPid: restart.pid }),
      statusline: statuslineShown(sighting),
      declaredRenderer: draw.declaredRenderer,
    },
    ...(tmuxPane !== null && {
      tmux: {
        pane: tmuxPane.pane,
        ...(tmuxValue !== undefined && { session: tmuxValue }),
      },
    }),
    // [LAW:one-source-of-truth] Passed straight through from the session's
    // hints. The daemon deliberately does NOT consult its own SSH_* env: that
    // env belongs to whichever shell spawned it, so it would confidently
    // mislabel every session that daemon serves.
    host: {
      ...(hostName !== undefined && { name: hostName }),
      ...(hostUser !== undefined && { user: hostUser }),
      ssh: hints.ssh,
    },
    // [LAW:one-source-of-truth] Always present — the daemon resolves every
    // one of these each render (for BuildLineOptions/basePalette), and these
    // are those exact values, so a config reading e.g. `.padding.effective`
    // always finds it.
    ...effectiveInputs(effective),
    history: draw.history,
    navigation: { back: draw.back },
    // The live width for feeds and source keys. A request can
    // project its own columns into its draw without replacing this payload.
    term: { cols: renderWidth(hints, sighting) },
    ...settingCounts,
    ...(configPath !== null && { configPath }),
    ...(resumeCommand !== null && { resumeCommand }),
    ...(bundle !== undefined && { candybarBin: candybarCommandOf(bundle) }),
    ...(sessionPayload !== undefined && { session: sessionPayload }),
    ...(burn !== undefined && { burn }),
    ...(speedPayload !== undefined && { speed: speedPayload }),
    ...(fiveHour !== undefined && {
      block: {
        // [LAW:one-source-of-truth] Both fields read straight from the
        // hookData rate-limit window; the DSL composes minutesUntilReset
        // against .block.resetsAt the same way weekly does. One
        // projection rule, two segments.
        nativeUtilization: fiveHour.used_percentage,
        resetsAt: fiveHour.resets_at,
      },
    }),
    ...(sevenDay !== undefined && {
      weekly: {
        percentage: sevenDay.used_percentage,
        resetsAt: sevenDay.resets_at,
      },
    }),
    ...(cachePayload !== undefined && { cache: cachePayload }),
    ...(contextPayload !== undefined && { context: contextPayload }),
    ...(metricsPayload !== undefined && { metrics: metricsPayload }),
    ...(activityPayload !== undefined && { activity: activityPayload }),
    ...(autoCompactValue !== undefined && { autocompact: autoCompactValue }),
    // The storage owner logs each read that failed: a failure here is a value,
    // drawn by the template reading it.
    ...projectSources(draw.sources, (name) => {
      const reading = unstamped(sourceFactOf(facts, name));
      return reading.kind === "pending" ? PENDING : reading;
    }),
  };
  return payload;
}

// [LAW:dataflow-not-control-flow] A source the view's config declares, as its
// world state carries it. The host learns a view's sources from the output of
// the turn that opened it, so the world state that turn drew from carries none
// of them yet, and each is not read yet: pending, never missing, so a segment
// over it draws pending rather than its default.
export const sourceFactOf = (
  facts: Pick<WorldState, "sources">,
  name: string,
): Fact<SourceValue> => facts.sources[name] ?? PENDING;

// What the draw knows of each source the view declares. Both check and the
// render record read these values.
export function sourceSummaryOf(
  names: readonly string[],
  runs: ReadonlyMap<string, SourceRun>,
  facts: Pick<WorldState, "sources" | "runs">,
): {
  readonly count: number;
  readonly pending: readonly string[];
  readonly failed: readonly FailedSource[];
} {
  const named: ReadonlyArray<readonly [string, Reading<unknown>]> = [
    ...names.map((name) => [name, sourceFactOf(facts, name)] as const),
    ...[...runs].map(
      ([name, run]) =>
        [
          name,
          run.kind === "ok"
            ? (facts.runs[run.value.digest] ?? UNREAD_RUN).reading
            : run,
        ] as const,
    ),
  ];
  return {
    count: named.length,
    pending: named.flatMap(([name, fact]) =>
      fact.kind === "pending" ? [name] : [],
    ),
    failed: named.flatMap(([name, fact]) =>
      fact.kind === "failed"
        ? [{ name, failedAt: fact.failedAt, reason: fact.reason }]
        : [],
    ),
  };
}

// [LAW:nothing-unseen] Spell the source summary for the render record.
export function sourceFieldsOf(summary: ReturnType<typeof sourceSummaryOf>): {
  readonly sources: string;
  readonly sourcesPending: string;
  readonly sourcesFailed: string;
} {
  return {
    sources: String(summary.count),
    sourcesPending: summary.pending.join(",") || "-",
    sourcesFailed: summary.failed.map(({ name }) => name).join(",") || "-",
  };
}

// [LAW:one-source-of-truth] The one projection of a view's sources into its
// payload: each at `.<scope>.<plugin>.<source>`, its variable's own name, as
// `read` answers it from the storage owner's lanes.
export function projectSources<P>(
  names: Iterable<string>,
  read: (name: string) => Outcome<JsonValue> | P,
): Record<PluginScope, SourcesPayload<P>> {
  // [LAW:dataflow-not-control-flow] Every scope is a key, empty or not, and
  // every source lands at its own payload path (`payloadPathOf`: the name it
  // is declared under), nested one object per dot — no branch on which scope
  // or plugin it is.
  const payload: Record<string, unknown> = Object.fromEntries(
    PLUGIN_SCOPES.map((scope) => [scope, {}]),
  );
  for (const name of names) {
    // [LAW:types-are-the-program] A source's name is
    // `<scope>.<plugin>.<source>`, each one identifier (the plugin loader),
    // which is what makes the nesting below the return type's shape.
    const keys = name.split(".");
    const leaf = keys.pop()!;
    const parent = keys.reduce<Record<string, unknown>>(
      (at, key) => (at[key] ??= {}) as Record<string, unknown>,
      payload,
    );
    parent[leaf] = read(name);
  }
  return payload as Record<PluginScope, SourcesPayload<P>>;
}

function burnOf(
  cost: number | null | undefined,
  duration: number | undefined,
): BurnPayload | undefined {
  const costPerHour =
    cost != null && duration != null
      ? projectCostPerHour(cost, duration)
      : undefined;
  return costPerHour === undefined ? undefined : { costPerHour };
}

// [LAW:one-source-of-truth] `speed` from its samples alone: a rate is current
// while the turn it measures is open, which the transcript says, so an idle
// session's rate ends at the write that closed its turn and the payload holds
// it with no clock.
// [LAW:dataflow-not-control-flow] The rates and the burn-rate history fold
// independently from one observation — an
// idle-after-burst session has a history but no current rate — and the whole
// `speed` key drops only when both are absent.
export function speedPayloadOf(
  obs: SpeedObservation,
): SpeedPayload | undefined {
  const rates = projectSpeed(obs);
  const history = projectSpeedHistory(obs);
  return rates !== undefined || history !== undefined
    ? { ...rates, ...(history !== undefined && { history }) }
    : undefined;
}

// [LAW:one-source-of-truth] The world state's facts every draw projects at
// its own instant (DRAW_PROJECTIONS) — the daemon's and check's
// alike, so none of them draws a projection another leaves out.
export function instantFacts(
  builtins: { readonly today: Reading<TodayFacts> },
  at: Instant,
  calendar: ZonedCalendar,
): { readonly today: TodayPayload | Pending | undefined } {
  return { today: todayOf(builtins.today, at, calendar) };
}

// [LAW:one-source-of-truth] `today` at a draw's instant: the day of the
// document's `today` fact the draw is at. A projection of the draw, never of
// the view's payload, since the day turns over at midnight with no source
// moving (DRAW_PROJECTIONS, src/config/payload-inputs.ts). A failed scan or
// ingest is logged by its owner, the usage store.
export function todayOf(
  fact: Reading<TodayFacts>,
  at: Instant,
  calendar: ZonedCalendar,
): TodayPayload | Pending | undefined {
  return over(fact, (facts) => {
    const today = projectToday(facts, at, calendar);
    return today.kind === "ok"
      ? {
          cost: today.value.cost,
          unpriced: today.value.unpriced,
          tokens: today.value.tokens,
        }
      : undefined;
  });
}

// [LAW:effects-at-boundaries] Pure: the settings read and the model's context
// window in, the payload shape out. The read never answers `absent` (a missing
// file is `auto`), so the family is in every payload once it is read.
export function projectAutoCompact(
  outcome: Reading<AutoCompactWindow>,
  contextWindow: number | undefined,
): AutoCompactPayload | Pending | undefined {
  switch (outcome.kind) {
    case "pending":
      return PENDING;
    case "absent":
      return undefined;
    case "failed":
      return { error: outcome.reason };
    case "ok":
      return autoCompactControls(outcome.value, contextWindow);
  }
}

// [LAW:effects-at-boundaries] The activity projection is pure: the provider's
// record in, the wire shape out. Returns undefined when the record says nothing
// is happening, so the family is dropped exactly like a provider that had no
// data — one absence policy, not two.
function projectActivity(info: ActivityInfo): ActivityPayload | undefined {
  const activeAt = info.todos.findIndex((t) => t.active);
  const todo: ActivityTodoPayload | undefined =
    info.todos.length === 0
      ? undefined
      : {
          total: info.todos.length,
          completed: info.todos.filter((t) => t.done).length,
          ...(activeAt >= 0 && {
            position: activeAt + 1,
            active: info.todos[activeAt]!.text,
          }),
        };
  const running = encodeTally(info.running);
  const done = encodeTally(info.done);
  const tool: ActivityToolPayload | undefined =
    running === undefined && done === undefined
      ? undefined
      : {
          ...(running !== undefined && { running }),
          ...(done !== undefined && { done }),
        };
  if (info.command === null && todo === undefined && tool === undefined) {
    return undefined;
  }
  return {
    ...(info.command !== null && { command: info.command }),
    ...(todo !== undefined && { todo }),
    ...(tool !== undefined && { tool }),
  };
}

// [LAW:one-source-of-truth] The ONE encoding of a tool tally, read back by one
// template helper. Absent (not an empty string) when there is nothing tallied,
// so the field is dropped rather than emitting a value a `when` would have to
// treat as falsy by coincidence.
function encodeTally(tally: readonly ToolTally[]): string | undefined {
  return tally.length === 0
    ? undefined
    : tally.map((t) => `${t.name}:${t.count}`).join(",");
}

// [LAW:types-are-the-program] Project an object with possibly-null fields
// down to a partial whose nulls have been dropped. If every field is null
// the result is undefined — caller treats that as "provider returned but
// had nothing usable" and omits the sub-object entirely.
function pickNonNull<T extends Readonly<Record<string, number | null>>>(
  src: T,
): { [K in keyof T]?: number } | undefined {
  const out: { [K in keyof T]?: number } = {};
  let any = false;
  for (const k of Object.keys(src) as Array<keyof T>) {
    const v = src[k];
    if (v !== null && v !== undefined) {
      out[k] = v;
      any = true;
    }
  }
  return any ? out : undefined;
}

// [LAW:types-are-the-program] Project the outcome-carrying GitInfo down to
// the flat shape the DSL input paths read. A pure fold: `ok` fields become
// values, `absent` and `failed` fields become MISSING keys (the DSL input
// fallback chain fills the declared default and records a last_error). It
// performs no effect ([LAW:effects-at-boundaries]): the git refresh that read a
// failure is what logged it.
function projectGitInfo(
  info: GitRead,
  pullRequest: Reading<PullRequest>,
): GitPayloadOf<Pending> {
  // [LAW:no-silent-failure] The PR deliberately breaks the `field` pattern: a
  // `failed` lookup is NOT dropped to a missing key (which the template can't
  // tell apart from "no PR"). It is surfaced as `prError` so the segment
  // renders a distinct marker; the lookup that failed logged the same reason
  // for the operator. `absent` is still a missing key (no PR / no forge →
  // segment off).
  // A PR not answered yet is every PR field not answered: the cell it draws
  // keeps its width while the rest of git draws as it stands.
  const pr =
    pullRequest.kind === "pending"
      ? pullRequest
      : prOfHead(pullRequest, info.head);
  return {
    branch: info.branch,
    status: info.status,
    ...okFields(info.aheadBehind, ({ ahead, behind }) => ({ ahead, behind })),
    staged: info.workingTree.staged,
    unstaged: info.workingTree.unstaged,
    untracked: info.workingTree.untracked,
    conflicts: info.workingTree.conflicts,
    ...okFields(info.sha, (sha) => ({ sha })),
    ...okFields(info.operation, (operation) => ({ operation })),
    ...okFields(info.committedAt, (committedAt) => ({ committedAt })),
    ...okFields(info.stashCount, (stash) => ({ stash })),
    ...okFields(info.upstream, (upstream) => ({ upstream })),
    ...okFields(trackingOf(info.upstream, info.aheadBehind), (tracking) => ({
      tracking,
    })),
    ...okFields(info.repoName, (repoName) => ({ repoName })),
    ...okFields(info.repoUrl, (repoUrl) => ({ repoUrl })),
    ...prFieldsOf(pr),
  };
}

// [LAW:dataflow-not-control-flow] The one fold of an outcome into payload
// fields: ok becomes its fields, absent and failed become missing keys.
function okFields<T, F extends object>(
  outcome: Outcome<T>,
  fields: (value: T) => F,
): F | Record<never, never> {
  return outcome.kind === "ok" ? fields(outcome.value) : {};
}

function prFieldsOf(
  pr: Pending | ReturnType<typeof prOfHead>,
): PrPayload | PrPendingOf<Pending> {
  switch (pr.kind) {
    case "pending":
      return {
        prNumber: PENDING,
        prState: PENDING,
        prUrl: PENDING,
        prError: PENDING,
        prEarlier: PENDING,
      };
    case "ok":
      return {
        prNumber: pr.value.number,
        prState: pr.value.state,
        prUrl: pr.value.url,
      };
    case "failed":
      return { prError: pr.reason };
    case "earlier":
      return { prEarlier: pr.value.state };
    case "absent":
      return {};
  }
}
