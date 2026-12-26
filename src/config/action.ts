// [LAW:types-are-the-program] The author-facing SHAPE of a decoupled, named
// ACTION — the config-file schema for `DslConfig.actions`. Pure data (no engine,
// no rich-js): the strongest theorem about what a user can declare. The loader
// narrows `unknown` to these; the runtime (render/action.ts) and the validator
// derivation (config/gates/state-validators.ts) consume them.
//
// [LAW:locality-or-seam] An action is the SEAM between the clickable
// REPRESENTATION (a template region, `{{ action "name" … }}`) and the BEHAVIOR
// (what the click does). They are joined by NAME: re-glyph a button without
// touching behavior; re-target an action without touching the template. This is
// the successor to the widget surface — a widget couples representation and
// behavior in one declaration; an action splits them so one template expresses
// anything (text, state-driven display, clickable regions) and the action table
// is the single, statically-enumerable set of effects those regions can fire.
//
// [LAW:one-source-of-truth] Because a `set` action carries its key and value
// SOURCE as literal data (a literal `to`, an option domain, or numeric bounds),
// the writable-key gate DERIVES from the action table (deriveActionValidators).
// A template references a NAME; it cannot smuggle an un-gated write. The rendered
// click and the gate share ONE source — the action declaration.
//
// [LAW:one-source-of-truth] The option-domain + effect-verb vocabulary lives
// HERE — action.ts is the surviving home now that the widget surface is gone.
// These are the shapes a picker draws options from and the set/copy/open/int
// discriminator the loader and the validator-derivation match on.

// [LAW:one-source-of-truth] The domain a picker draws options from. Resolved
// through option-domain.ts's registry — themes/endcaps are registry-backed
// static lists, "styles" is the one PER-CONFIG domain (the merged `styles`
// block's names, threaded as data rather than consulted from a module
// constant), and an inline array is its own domain, needing no registration
// at all. Re-exported here so ActionDecl stays self-contained to read.
import type { OptionDomain } from "./option-domain.js";
import type { GestureName } from "../click/gesture.js";
import type { SlashLine } from "../claude-input/slash-line.js";
import type { StartableAgentId } from "../agents/registry.js";
import {
  DEFAULT_WRITE_LAYER,
  LAYER_ROLES,
  type LayerChoice,
  type LayerRole,
} from "./layer-role.js";
import type { Asked } from "../utils/outcome.js";
export type { OptionDomain } from "./option-domain.js";

// [LAW:types-are-the-program] The top-level discriminator of an ActionDecl — the
// click effect is keyed by which of these is present. The loader proves
// exactly-one-of; the renderer and validator-derivation match with no fallthrough.
//
// [LAW:one-source-of-truth] `persist` is `set`'s PERSISTENT twin: `set`
// mutates per-session SessionState, `persist` mutates the config's DEFAULT
// by writing the config FILE itself (candybar-config-dqe — the one durable
// store; the write splices the value in place so the file's comments
// survive). `reset` returns that key to its bundled default — its paths in
// the file and the session's pick (resetLayers) — the gated way back a
// machine write needs, since one with no way back would be a one-way ratchet.
//
// [LAW:one-source-of-truth] `undo`/`redo` (brandon-layout-edit-2gc.2) are
// `reset`'s FINE-GRAINED siblings: `reset` returns one named key to the
// bundled default outright (the coarse "forget this setting" case); `undo`/`redo` step the session's
// history of every settings change — session picks and config-file writes
// alike — back and forth. Neither carries a key: the history is one stack per
// session (src/renderer/settings-history.ts), so the action is a bare marker,
// like `int: true` is for a set-int cursor. `save` is the third marker: it
// writes every setting the session holds unsaved (src/renderer/setting-drafts.ts)
// to the config file, and the daemon — not the click — knows which they are.
// `back` is undo's twin over what is OPEN rather than what is set: it restores
// the menus, tabs, pickers and edit mode the session's last navigating click
// changed (src/renderer/navigation-history.ts), and leaves every setting alone.
export type ActionKey =
  | "deal"
  | "settings"
  | "set"
  | "persist"
  | "copy"
  | "open"
  | "view"
  | "reset"
  | "undo"
  | "redo"
  | "back"
  | "rewind"
  | "revert"
  | "save"
  | "preset"
  | "themeDefault"
  | "slash"
  | "launch"
  | "run"
  | "do";

type ActionLayerFor<Key extends ActionKey> = NonNullable<
  Extract<ActionDecl, Record<Key, unknown>> extends infer Action
    ? Action extends { readonly layer?: infer Layer }
      ? Layer
      : never
    : never
>;

type ActionLayerChoices = {
  [Key in ActionKey as ActionLayerFor<Key> extends never
    ? never
    : Key]: ReadonlyArray<ActionLayerFor<Key>>;
};

// [LAW:one-source-of-truth] The layers each config-writing action may name:
// a role of the session's chain, or, for save alone, `ask` — the one write
// whose click binds no value of its own, so it can bind the layer. An action
// absent here writes no config and names no layer.
export const LAYER_CHOICES: Partial<Record<ActionKey, readonly LayerChoice[]>> =
  {
    persist: LAYER_ROLES,
    reset: LAYER_ROLES,
    preset: LAYER_ROLES,
    themeDefault: LAYER_ROLES,
    save: [...LAYER_ROLES, "ask"],
  } satisfies ActionLayerChoices;

// [LAW:types-are-the-program] An ActionDecl is the click effect a named action
// binds to. The top-level discriminator is which of `set`/`copy`/`open` is
// present (the CacheDecl/widget-Action pattern); a `set` is sub-discriminated by
// its value SOURCE — `to` (literal), `from` (option-bound), or `min/max/by`
// (bounded step). The loader proves exactly-one-of at each level; the renderer
// and the validator-derivation match on the present key with no fallthrough.
//
//   set + to            — write a literal value -> allow-list {to}
//   set + from          — write the option the template binds at render
//                         (a picker ranges the domain — a registered name like
//                         "themes", or an inline literal array) -> allow-list
//                         {options}
//   set + min/max/by    — write wrap(current ± by) clamped to [min,max]
//                         (a stepper affordance) -> range [min,max]
//   set + int           — write any integer the render binds (a paged cursor:
//                         -1 closed / 0..N pages, clamp owned by the renderer)
//                         -> int gate (unbounded). The missing primitive a
//                         width-paginated picker needs — its page key accepts any
//                         integer, which no bounded/literal arm can express.
//   set + cycle         — write the SUCCESSOR of the current value in the
//                         member list, wrapping; a current value outside the
//                         domain counts as the first member (so the second
//                         member is the "first click" target — order members
//                         default-state-first). The bounded stepper's sibling:
//                         a stepper steps a range, a cycle steps an enumerated
//                         domain (toggles, N-state cyclers, accordion paths)
//                         -> allow-list {members}
//   copy                — copy templated text to the clipboard -> no gate
//   open                — open a templated target in the editor -> no gate
//   undo                — step the session's settings history one
//                         click back (a session pick or any persist/reset/
//                         layout write) -> no gate, no key: there is nothing a
//                         template could smuggle, since the value restored is
//                         whatever the daemon's own history recorded, never
//                         wire input
//   redo                — the inverse of undo: re-apply the most recently
//                         undone step -> no gate, no key
//   back                — restore what the session's last navigating click
//                         opened or closed -> no gate, no key: the values
//                         restored are the daemon's own record, never wire
//                         input
//   revert              — drop every pick the session level holds, back to
//                         what the config files give -> no gate, no key:
//                         which settings it drops is the session's own state,
//                         never wire input
//   save                — write every unsaved setting to the config file and
//                         release it from the session -> no gate of its own:
//                         each value re-crosses the session gate that admitted
//                         it, and no value rides the wire
//   preset: "save"      — write the bar the session renders into the config
//                         file as a new preset and switch to it -> no gate of
//                         its own: its values re-cross the session gate
//   preset: "delete"    — delete the preset `name` (a template, evaluated at
//     + name              render) from the config file -> no gate of its own:
//                         the daemon refuses a bundled preset or one the file
//                         does not declare
//   themeDefault: "save" — write the look the session draws (shade,
//                         variation, style) into the config file as the active
//                         theme's default -> no gate of its own: the values are
//                         the daemon's own resolution, never wire input
//   slash               — type the declared slash command into this
//                         session's Claude Code prompt -> no gate: the verb
//                         honours only lines the config declares
//   do                  — fire several declared actions in one click: the
//                         first is the click's face (its display rule and
//                         current-state mark are the region's), the rest ride
//                         along -> no gate of its own: every member is a
//                         declared action whose gate is already derived
//   removeSegment       — (persist only) remove the named segment from the
//                         preset-root the `persist` key addresses
//                         (`presets.<name>.root`) -> allow-list {one op
//                         token — see src/config/layout-ops.ts}
//   insertSegment +
//     anchor + relation  — (persist only) insert a named segment before/after
//                         an existing one, same key shape -> allow-list {one
//                         op token}
//   insertSegmentFrom +
//     anchor + relation  — (persist only) insertSegment's domain-sourced
//                         sibling (brandon-layout-edit-2gc.3): the segment
//                         name is picked from an option domain at render
//                         (a `{{ menu }}`'s bound option) rather than fixed
//                         at author time -> allow-list {one op token per
//                         domain member}
//
// [LAW:one-source-of-truth] `set` writes SessionState and `persist` writes
// the config file, so only those two derive a validator (through
// the SAME shared registry algebra — see validator-registry.ts). copy/open/
// reset write nothing SPEC-shaped (reset's target is gated by key membership,
// not a value domain) — they derive nothing. The vocabulary grows by arms (a
// `run`, a future `open-url`), not by validator plumbing.
//
// [LAW:one-type-per-behavior] `persist` mirrors `set`'s four value-source
// arms verbatim (to/from/min-max-by/cycle) MINUS `int`: an unbounded page
// cursor is a UI-only paging concept (a picker's own navigation state) with
// no meaning as a persisted config default.
//
// [LAW:locality-or-seam] `removeSegment`/`insertSegment` are `persist`-ONLY
// (brandon-layout-edit-2gc.1) — a structural edit is always a durable write
// to the config file by design, so there is no SessionState twin. Every operation is fully literal at config-author time — the
// segment names and relation are DATA the loader proves at load, not a
// runtime picker — so each declared action has exactly one legal request,
// gated the same one-member-allow-list way a literal `to` already is.
//
// Every action that writes config names the layer of the session's chain it
// writes; absent, the user's.
interface Writes {
  readonly layer?: LayerRole;
}
// [LAW:one-source-of-truth] The other gestures an action answers, as the
// gesture's canonical name (src/click/gesture.ts) and the declared action each
// runs. The action's own effects stay its plain click.
export interface Gestures {
  readonly on?: Readonly<Record<GestureName, string>>;
}
// [LAW:one-source-of-truth] The declared variable whose value says why the
// action cannot act in the session a draw is for, "" where it can. A click it
// withholds is drawn without a link and `{{ unavailable "name" }}` says why;
// a `slash` action carries its verb's need besides.
interface Availability {
  readonly unavailable?: string;
}
// Presentation of effective setting changes committed by this click.
export type SettingsAnimation = "reel";
export type ActionDecl = ActionArm &
  Gestures &
  Availability & { readonly animate?: SettingsAnimation };
export interface DealScope {
  readonly globals?: readonly string[];
  readonly placements?: readonly string[];
}
// The signed scope is compared to the current declaration before expanding any
// placements. The two lists have a fixed order regardless of object key order.
export const dealDeclaration = (scope: DealScope): string =>
  JSON.stringify([scope.globals ?? [], scope.placements ?? []]);

export interface SettingWrite {
  readonly key: string;
  readonly value: string;
}

// A wire target for a settings action. The ordinary set-state gate checks the
// addressed row at execution, including the full identity of a placement.
export const SETTINGS_WRITE_PREFIX = "candybar.setting.";

export const settingWritePairs = (writes: readonly SettingWrite[]): string[] =>
  writes.flatMap(({ key, value }) => [SETTINGS_WRITE_PREFIX + key, value]);

type ActionArm =
  | { readonly deal: DealScope }
  | { readonly settings: readonly SettingWrite[] }
  | { readonly set: string; readonly to: string }
  | { readonly set: string; readonly from: OptionDomain }
  | {
      readonly set: string;
      readonly min: number;
      readonly max: number;
      readonly by: number;
    }
  | { readonly set: string; readonly int: true }
  | { readonly set: string; readonly toggleMember: true }
  | { readonly set: string; readonly cycle: readonly string[] }
  | ({ readonly persist: string; readonly to: string } & Writes)
  | ({ readonly persist: string; readonly from: OptionDomain } & Writes)
  | ({
      readonly persist: string;
      readonly min: number;
      readonly max: number;
      readonly by: number;
    } & Writes)
  | ({ readonly persist: string; readonly cycle: readonly string[] } & Writes)
  | ({ readonly persist: string; readonly removeSegment: string } & Writes)
  | ({
      readonly persist: string;
      readonly insertSegment: string;
      readonly anchor: string;
      readonly relation: "before" | "after";
    } & Writes)
  // [LAW:one-source-of-truth] brandon-layout-edit-2gc.3's DOMAIN-SOURCED
  // sibling of `insertSegment`: the same tree op, but the segment name comes
  // from the template's bound option (a picker/menu cell) instead of being
  // fixed at config-author time — exactly the `to`-vs-`from` split `set`/
  // `persist` already draw, one arm over. `anchor`/`relation` stay literal
  // (the POSITION is still author-time data; only WHICH segment lands there
  // is picked at render). This is what makes a `{{ menu "insertHere" }}`
  // legal over a structural edit: `requireOptionKind` (render/picker.ts)
  // admits it alongside set-option/persist-option, and the click writes
  // `encodeLayoutOp({ op: "insert", segment: <picked>, anchor, relation })` —
  // the SAME wire shape a literal `insertSegment` action emits, so undo/redo
  // and the daemon's apply-layout-op handler need no changes at all.
  | ({
      readonly persist: string;
      readonly insertSegmentFrom: OptionDomain;
      readonly anchor: string;
      readonly relation: "before" | "after";
    } & Writes)
  | { readonly copy: string }
  | { readonly open: string }
  // [LAW:one-type-per-behavior] Open a declared segment in Candybar's bounded,
  // scrollable multiline text panel (reusing the same `textPanel` stand-in
  // viewer diagnostics uses). The target segment is proved declared at load.
  | { readonly view: string }
  | ({ readonly reset: string } & Writes)
  | { readonly undo: true }
  | { readonly redo: true }
  | { readonly back: true }
  | { readonly rewind: true }
  // Revert: drop every pick the session level holds. It writes no config
  // file, so it names no layer.
  | { readonly revert: true }
  // Save writes the user layer by default, as every config write does;
  // `ask` has each link bind one of the session's writable layers.
  | { readonly save: true; readonly layer?: LayerChoice }
  // Save as preset (brandon-save-undo-bwi.o6u). `save` takes nothing — the
  // daemon names the preset and reads what it holds at click time — while
  // `delete` names its preset by a template, like `copy`'s text, so one
  // declaration serves "delete the preset I am in" and "delete this one".
  | ({ readonly preset: "save" } & Writes)
  | ({ readonly preset: "delete"; readonly name: string } & Writes)
  // The active theme's default look (candybar-theme-colours-6fq5.ix8): the
  // daemon reads the theme and the look at click time, as `preset: "save"`
  // reads the bar it copies, so the declaration carries nothing but the verb.
  | ({ readonly themeDefault: "save" } & Writes)
  // [LAW:parse-dont-validate] Type a slash command into the clicked session's
  // Claude Code prompt (src/claude-input/edge.ts). The line is a `SlashLine`,
  // proved at load, and a click is honoured only as a line some declared
  // `slash` action holds, so a URL cannot make up what gets typed.
  | { readonly slash: SlashLine }
  // [LAW:effects-at-boundaries] Start a coding agent under the bar in a new
  // window beside the clicked session's tmux pane, in the session's project
  // directory and environment (src/daemon/agent-window.ts). The agent is one
  // candybar can start, proved at load.
  | { readonly launch: StartableAgentId }
  // [LAW:effects-at-boundaries] Run a program for the clicked session: the
  // program and its arguments, with no shell, and the variables laid over the
  // session's process environment, every one a template the draw evaluates.
  // `refreshes` names the declared sources the program writes, each pending
  // from the click until it exits. `cwd` is the directory of the file that
  // declares the action, recorded by the loader: the program runs there, so
  // a session's worktree removed since its last render can't fail the spawn.
  | RunAction
  // [LAW:composability] One click, several effects, built from actions that
  // already exist rather than from a new write vocabulary: entering edit mode
  // and closing the menu it was entered from is `edit.toggle` and a close,
  // named together. The tuple type states the one structural fact — there is
  // always a head, the member whose display the region shows.
  | { readonly do: readonly [string, ...string[]] };

// [LAW:types-are-the-program] Authored actions may omit a layer. Everything
// from the validated configuration carries a layer on each durable action.
type WithResolvedLayer<A> = A extends ActionDecl
  ? "layer" extends keyof A
    ? A & Required<Pick<A, "layer">>
    : A
  : never;

export type ResolvedActionDecl = WithResolvedLayer<ActionDecl>;

const defaultLayer = <Choice extends LayerChoice>(choice: Choice | undefined) =>
  choice ?? DEFAULT_WRITE_LAYER;

export function resolveActionLayer(action: ActionDecl): ResolvedActionDecl {
  if ("save" in action) return { ...action, layer: defaultLayer(action.layer) };
  if (
    "persist" in action ||
    "reset" in action ||
    "preset" in action ||
    "themeDefault" in action
  )
    return { ...action, layer: defaultLayer(action.layer) };
  return action;
}

export interface RunAction {
  readonly run: readonly [string, ...string[]];
  readonly env: Readonly<Record<string, string>>;
  readonly refreshes: readonly string[];
  // The declaring file's directory; null for the bundled config, which has no
  // file and whose runs go in the user's home (the daemon's `locations`).
  readonly cwd: string | null;
}

// [LAW:one-source-of-truth] A run's declaration as its link signs it, spelled
// once for the draw that signs and the click that verifies: a link verifies
// only while its action is declared as it was when the bar drew it, so an
// edited run never runs what was drawn before the edit.
export function runDeclaration(a: RunAction): string {
  return JSON.stringify([a.run, Object.entries(a.env), a.cwd, a.refreshes]);
}

// [LAW:one-source-of-truth] Whether a declaration `runDeclaration` spelled
// declares an environment for its run. It is read here, beside its spelling,
// so the layout has one owner and no reader indexes into it.
// [LAW:parse-dont-validate] A text this build's spelling could not have made
// (another build's, or no declaration at all) does not read, and the caller
// is told so instead of being answered "none".
export function runDeclaresEnvironment(declaration: string): Asked<boolean> {
  const unread: Asked<boolean> = {
    kind: "failed",
    reason: "is not a run's declaration as this build spells one",
  };
  let spelled: unknown;
  try {
    spelled = JSON.parse(declaration);
  } catch {
    return unread;
  }
  if (!Array.isArray(spelled) || spelled.length !== 4) return unread;
  const [, env]: readonly unknown[] = spelled;
  return Array.isArray(env) ? { kind: "ok", value: env.length > 0 } : unread;
}

export type SlashAction = Extract<ActionDecl, { readonly slash: string }>;

// [LAW:one-source-of-truth] The actions one action fires or answers with: a
// `do`'s members, and the target of each gesture it binds. Every walk that
// asks which actions an action reaches (what a click reads, a plugin's names,
// what wants edit mode) asks this, so a new reference field is
// listed once. A walk that rewrites a field (`mapActionNames`) or checks one
// by its own rule (the loader's `do` and `on` checks) goes field by field.
export const actionMembers = (a: ActionDecl): readonly string[] => [
  ...("do" in a ? a.do : []),
  ...Object.values(a.on ?? {}),
];

// [LAW:one-source-of-truth] The templates an action's own text holds, by
// field: `copy`'s and `open`'s text, a preset delete's `name`, and a `run`'s
// program, arguments and environment values, each evaluated where the action
// is realized. Every walk of an action's text asks this, so an arm's templates
// are listed once.
// The walk that rewrites them is the same list (`mapActionTemplates`).
export function* actionTemplates(
  a: ActionDecl,
): IterableIterator<readonly [field: string, source: string]> {
  const found: Array<readonly [string, string]> = [];
  mapActionTemplates(a, (source, field) => {
    found.push([field, source]);
    return source;
  });
  yield* found;
}

export function mapActionTemplates(
  a: ActionDecl,
  f: (source: string, field: string) => string,
): ActionDecl {
  if ("copy" in a) return { ...a, copy: f(a.copy, "copy") };
  if ("open" in a) return { ...a, open: f(a.open, "open") };
  if ("preset" in a && a.preset === "delete")
    return { ...a, name: f(a.name, "name") };
  if ("run" in a) {
    const run = a.run.map((item, i) => f(item, `run.${i}`)) as [
      string,
      ...string[],
    ];
    return {
      ...a,
      run,
      env: Object.fromEntries(
        Object.entries(a.env).map(([name, value]) => [
          name,
          f(value, `env.${name}`),
        ]),
      ),
    };
  }
  return a;
}

// [LAW:types-are-the-program] Does this action take the value it writes from
// the TEMPLATE (a picker's bound option, a cursor's integer, a save's
// chosen layer)? Such an action
// cannot ride behind a `do` head: only the head is bound a display, so a
// follower would write the head's display as its own value. The loader asks
// this of every follower (cross-ref.ts), so the case is a load error rather
// than a wrong write.
export function actionBindsTemplateValue(a: ActionDecl): boolean {
  return (
    "from" in a ||
    "int" in a ||
    "toggleMember" in a ||
    "insertSegmentFrom" in a ||
    ("save" in a && a.layer === "ask")
  );
}

// [LAW:one-source-of-truth] Whether a click on an action is bound a template
// value: a `do` is bound through its head, whose display the click carries.
// The loader's gesture check and the compiled entry both ask this.
export function bindsTemplateValue(
  actions: Readonly<Record<string, ActionDecl>>,
  a: ActionDecl,
): boolean {
  const head = headOf(actions, a);
  return head !== undefined && actionBindsTemplateValue(head);
}

// [LAW:one-source-of-truth] The action a click on `a` presents as: a `do`'s
// head, else the action itself. The click-time handlers that read an action's
// domain resolve it here, as the loader's gesture check does.
export function headOf(
  actions: Readonly<Record<string, ActionDecl>>,
  a: ActionDecl,
): ActionDecl | undefined {
  return "do" in a ? actions[a.do[0]] : a;
}
