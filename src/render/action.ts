import type { LayerIdentities } from "../config/config-snapshot.js";
import { isSettingKey } from "../config/session-key.js";
// [LAW:locality-or-seam] The runtime half of the actions seam. A `{{ action
// "name" display [boundValue] }}` call binds one clickable region (an OSC-8 span)
// to a statically-declared, named action. This module compiles the action table
// (pre-parsing copy/open templates once) and realizes a named action against the
// live state into ONE RichText whose span carries the click URL.
//
// [LAW:one-source-of-truth] The action NAME is the seam: the template supplies
// the REPRESENTATION (the display text), the action declaration supplies the
// BEHAVIOR (what value is written / copied / opened). The same declaration that
// realizes this click derives the wire gate (deriveActionValidators), so the
// rendered click and the gate cannot diverge.
//
// [LAW:dataflow-not-control-flow] `{{ action … }}` is ONE template expression, so
// it emits ONE value — a RichText carrying one OSC-8 span. The realization is a
// single total fold over the compiled-action union: each arm projects (effect,
// active) as DATA, never a branch that skips work.
//
// [LAW:one-way-deps] This is the action feature's runtime. It lives in render/
// (which depends on template-engine/), reads template-engine/scope, and is
// injected into the engine by the caller (registerDslConfig hands the action
// FuncMap in as data). The generic engine never imports this module.

import { disposeSymbol } from "../utils/dispose-symbol.js";
import type { PlacedSegment } from "../dsl/node-registry.js";
import type { SessionId } from "../daemon/foundations/session-id.js";
import {
  RichText,
  RichTextBuilder,
  Style,
  type Palette,
} from "@promptctl/rich-js";
import type { FuncMap, Template } from "@promptctl/go-template-js";
import type { VariableStore } from "../var-system/store.js";
import type { SourceRegistry } from "../var-system/sources.js";
import { toString as varToString } from "../var-system/types.js";
import { buildScope } from "../template-engine/scope.js";
import { evaluatePlain } from "../template-engine/engine.js";
import {
  dealDeclaration,
  settingWritePairs,
  type SettingsAnimation,
  type SettingWrite,
  bindsTemplateValue,
  runDeclaration,
  type ResolvedActionDecl,
} from "../config/action.js";
import {
  resolveOptionDomain,
  type DomainLibrary,
  type OptionLabel,
  type OptionPalette,
  type RenderPalettes,
  type ResolvedDomain,
} from "../config/option-domain.js";
import { refuseSurplus } from "../template-engine/optional-tail.js";
import { pickCycleDisplay } from "../config/disclosure.js";
import {
  RELAUNCH_PID_VAR,
  RENDERER_SETTING,
  SLASH_UNAVAILABLE,
  LAUNCH_UNAVAILABLE,
} from "../config/lanes.js";
import { resolvedStyle } from "./rich-theme.js";
import {
  CONFIG_KEY_TO_EFFECTIVE_VAR,
  CONFIG_KEY_TO_SETTING,
  EXPRESSION_SLOT_OF_KEY,
} from "../config/setting-projections.js";
import { actionValueSpelling } from "../config/loader/persist-target.js";
import {
  keyDomain,
  memberDomainOf,
  type SettingRow,
} from "../config/setting-table.js";
import { controlApply } from "../config/setting-control.js";
import type { MemberDomain } from "../config/member-domain.js";
import type { ExpressionSlot } from "../themes/policy.js";
import { encodeLayoutOp, type LayoutOp } from "../config/layout-ops.js";
import type { Decor, Wear } from "../themes/decor.js";
import {
  configWriteEffect,
  layerGuard,
  VERB_APPLY_LAYOUT_OP,
  VERB_COPY,
  VERB_OPEN_VSCODE,
  VERB_REDO,
  VERB_BACK,
  VERB_REWIND,
  VERB_REVERT,
  VERB_RESET_CONFIG,
  VERB_RING_CONFIG,
  VERB_RING_STATE,
  VERB_SAVE,
  VERB_SAVE_PRESET,
  VERB_SAVE_THEME_DEFAULT,
  VERB_DELETE_PRESET,
  VERB_SET_CONFIG,
  VERB_SET_STATE,
  VERB_STEP_CONFIG,
  VERB_STEP_STATE,
  VERB_TOGGLE_MEMBER,
  VERB_UNDO,
  VERB_SLASH,
  VERB_LAUNCH,
} from "../click/wire.js";
import {
  DEAL_STEP,
  RESET_LOOK_STEP,
  availableRing,
  centreOf,
  spellStep,
  spellUnavailable,
  stepOffset,
  type OptionStep,
} from "./option-ring.js";
import { HOVER, type GestureName } from "../click/gesture.js";
import { HOVER_REGION } from "../config/click-mode.js";
import { encodePanelTarget, PANEL_VIEWING } from "../config/door.js";
import type { ActiveSegmentRef } from "./active-segment.js";
import {
  actionTarget,
  type DrawnAction,
  type DrawnEffect,
  type DrawnLink,
} from "./drawn-link.js";
import { styleWithLink } from "./link-style.js";
import {
  LAYER_ROLES,
  layerRoleOf,
  type LayerChoice,
  type LayerRole,
} from "../config/layer-role.js";

// ─── Compiled shapes ───────────────────────────────────────────────────────────

// [LAW:types-are-the-program] A compiled action mirrors ActionDecl, discriminated
// by `kind`. Each `set` arm carries the SessionState `key` it writes plus the
// `stateVar` that reads it back (resolved from the key, so the displayed/active
// value and the written value are one source — the same resolution a stepper
// widget uses). A literal carries its fixed `value`; an option binds the value
// from the template at render; a bounded carries its [min,max]/by navigation.
// copy/open carry a pre-parsed template evaluated against the live scope.
type CompiledActionShape =
  | {
      readonly kind: "deal";
      readonly name: string;
      readonly declaration: string;
      readonly controls: ReadonlyArray<RingHead | undefined>;
    }
  | { readonly kind: "settings"; readonly writes: readonly SettingWrite[] }
  | {
      readonly kind: "toggle-member";
      readonly key: string;
      readonly domain: MemberDomain;
      readonly rule: { readonly key: string; readonly stateVar: string };
    }
  | {
      readonly kind: "set-literal";
      readonly key: string;
      readonly value: string;
      readonly stateVar: string;
    }
  | {
      readonly kind: "set-option";
      readonly spell: (value: string) => string;
      readonly key: string;
      readonly stateVar: string;
      // The resolved option domain. Stored at compile so a picker can iterate it
      // without re-resolving the source list, and so the set-option IS
      // self-describing (it knows its own domain), not just a key.
      readonly options: readonly string[];
      // [LAW:one-source-of-truth] The domain's OTHER facet, resolved at the same
      // moment from the same registry entry: how a member paints itself, when
      // the domain is colour-valued (brandon-picker-31z). Always present as a
      // key, `undefined` for every domain that is not, so a reader discriminates
      // on the kind it already has rather than on whether a field was spread in.
      readonly paletteOf: OptionPalette | undefined;
      // The domain's display facet: what a list shows for a member.
      readonly labelOf: OptionLabel | undefined;
      // [LAW:one-source-of-truth] The domain's catalogue facet, resolved from the
      // same registry entry as `paletteOf`; `undefined` unless the domain is one.
      readonly library: DomainLibrary | undefined;
    }
  | {
      // [LAW:types-are-the-program] A stepper affordance. It carries ONLY the
      // render-invariant click intent: the state `key` and the signed delta `by`.
      // It deliberately holds NO stateVar/min/max and reads NO current value at
      // render — the absolute target is computed at APPLY time from live state
      // (the daemon's step-state handler), so the emitted link is byte-identical
      // across renders and N rapid clicks each re-read-and-step. [LAW:one-source-
      // of-truth] the bounds live once in the range validator the handler reads.
      readonly kind: "set-bounded";
      readonly key: string;
      readonly by: number;
    }
  | {
      // [LAW:types-are-the-program] An int cursor: it writes whatever integer the
      // render binds (the picker's page nav supplies -1/p±1; a bare `{{ action }}`
      // supplies its display/boundValue). The gate is an unbounded int — the
      // renderer owns clamping to valid pages, exactly as set-bounded owns wrap.
      readonly kind: "set-int";
      readonly key: string;
      readonly stateVar: string;
    }
  | {
      // [LAW:types-are-the-program] An enumerated-domain stepper: the click
      // moves one member on from the value the key holds WHEN IT LANDS (wrapping;
      // a value outside the domain counts as the first member). The link names
      // this action and the step, never the member it lands on, so it means the
      // same thing on every draw: a terminal keeps the link it found when the
      // mouse last moved, and a link that wrote the draw's successor would
      // repeat that write on every click after the first. The display still
      // names the state the bar shows (cycleIndex), which is all a draw knows.
      readonly kind: "set-cycle";
      // The action's own name: the link carries it, and the click resolves the
      // members from the clicking session's config by it.
      readonly name: string;
      readonly key: string;
      readonly stateVar: string;
      readonly members: readonly string[];
    }
  | { readonly kind: "copy"; readonly text: Template<RichText> }
  | { readonly kind: "open"; readonly target: Template<RichText> }
  | { readonly kind: "view"; readonly segment: string }
  // [LAW:one-source-of-truth] `persist`'s twin of the set-* kinds above,
  // MINUS set-int (a page cursor is never persisted — see action.ts). Carries
  // the SAME shapes for the SAME reason: a persistent write is gated and
  // realized exactly like a session write, only the wire verb (VERB_SET_CONFIG/
  // VERB_STEP_CONFIG) and the write's durability differ.
  | {
      readonly kind: "persist-literal";
      readonly key: string;
      readonly layer: LayerRole;
      readonly value: string;
      readonly stateVar: string;
    }
  | {
      readonly kind: "persist-option";
      readonly spell: (value: string) => string;
      readonly key: string;
      readonly layer: LayerRole;
      readonly stateVar: string;
      readonly options: readonly string[];
      // set-option's durability twin, so it carries the same domain facts.
      readonly paletteOf: OptionPalette | undefined;
      // The domain's display facet: what a list shows for a member.
      readonly labelOf: OptionLabel | undefined;
      // [LAW:one-source-of-truth] The domain's catalogue facet, resolved from the
      // same registry entry as `paletteOf`; `undefined` unless the domain is one.
      readonly library: DomainLibrary | undefined;
    }
  | {
      readonly kind: "persist-bounded";
      readonly key: string;
      readonly layer: LayerRole;
      readonly by: number;
    }
  | {
      readonly kind: "persist-cycle";
      readonly name: string;
      readonly key: string;
      readonly layer: LayerRole;
      readonly stateVar: string;
      readonly members: readonly string[];
    }
  // [LAW:one-source-of-truth] The gated way back to the bundled default: clears
  // one key from the config file and the session (resetLayers). Carries only the key — there is no value to
  // realize, so it shares copy/open's "no gate" shape at compile time (the
  // GATE is the key-membership check the reset-config verb handler applies).
  | { readonly kind: "reset"; readonly key: string; readonly layer: LayerRole }
  // [LAW:one-source-of-truth] brandon-layout-edit-2gc.1's structural-edit
  // arms. Fully literal at compile time (the op IS the declaration — no
  // template-bound option, unlike persist-option), so `op` is precomputed
  // here rather than reconstructed from raw fields at every realize() call.
  | {
      readonly kind: "layout-op";
      readonly key: string;
      readonly layer: LayerRole;
      readonly op: LayoutOp;
    }
  // [LAW:one-source-of-truth] brandon-layout-edit-2gc.3's domain-sourced
  // sibling of layout-op: `anchor`/`relation` are fixed at compile time (the
  // POSITION is author-time data) but the segment name comes from the
  // template's bound option — the option-picking shape `persist-option`
  // already has, minus the value being written VERBATIM. `requireOptionKind`
  // (render/picker.ts) admits this kind alongside set-option/persist-option
  // so a `{{ menu }}`/`{{ picker }}` can drive it with zero picker changes;
  // only the WRITE (realize(), below) differs — it encodes the picked option
  // into a LayoutOp instead of persisting it as-is.
  | {
      readonly kind: "layout-op-option";
      readonly key: string;
      readonly layer: LayerRole;
      readonly anchor: string;
      readonly relation: "before" | "after";
      readonly options: readonly string[];
      // Carried for the same reason the other two option kinds carry it: the
      // rule is "a picker over a colour-valued domain paints its options",
      // uniform over every option kind, not a list of kinds that qualify.
      // Segment names are not colour-valued, so this is `undefined` in practice.
      readonly paletteOf: OptionPalette | undefined;
      // The domain's display facet: what a list shows for a member.
      readonly labelOf: OptionLabel | undefined;
      // [LAW:one-source-of-truth] The domain's catalogue facet, resolved from the
      // same registry entry as `paletteOf`; `undefined` unless the domain is one.
      readonly library: DomainLibrary | undefined;
    }
  // [LAW:one-source-of-truth] A step of the session's settings history —
  // `reset`'s fine-grained sibling. No key: there is nothing to carry, since
  // the history (not this action) decides which step moves.
  | { readonly kind: "undo" }
  | { readonly kind: "redo" }
  // A step of the session's navigation history — the same keyless shape.
  | { readonly kind: "back" }
  | { readonly kind: "rewind" }
  // The session's picks to drop, resolved by the renderer at click time.
  | { readonly kind: "revert" }
  | { readonly kind: "reset-look"; readonly name: string }
  // Write every unsaved setting — the daemon derives which at click time — to
  // a layer, or to the one the click binds (`ask`).
  | { readonly kind: "save"; readonly layer: LayerChoice }
  // Save the bar as a new preset, or delete the preset the template names.
  | { readonly kind: "preset-save"; readonly layer: LayerRole }
  | {
      readonly kind: "preset-delete";
      readonly layer: LayerRole;
      readonly name: Template<RichText>;
    }
  // Save the session's look as the active theme's default.
  | { readonly kind: "theme-default-save"; readonly layer: LayerRole }
  // The declared slash command, compiled in from the declaration.
  | { readonly kind: "slash"; readonly line: string }
  // The declared agent to launch, compiled in from the declaration.
  | { readonly kind: "launch"; readonly agent: string }
  // [LAW:one-source-of-truth] A `run`: its program, arguments and environment
  // values pre-parsed, evaluated by the draw into the link it signs. It
  // carries its own name and its declaration, which the link signs: the click
  // looks the declaration up by name and verifies it is the one drawn.
  | {
      readonly kind: "run";
      readonly name: string;
      readonly declaration: string;
      readonly argv: ReadonlyArray<Template<RichText>>;
      readonly env: ReadonlyArray<
        readonly [name: string, value: Template<RichText>]
      >;
    }
  // [LAW:composability] Several compiled actions fired by one click. `head` is
  // the one the region presents as — its display rule, its current-state mark,
  // and the value a template binds — and `rest` ride along behind it.
  | {
      readonly kind: "do";
      readonly head: CompiledActionDecl;
      readonly rest: readonly CompiledActionDecl[];
    };

export type CompiledActionDecl = CompiledActionShape & {
  readonly animate?: SettingsAnimation;
  readonly bindsTemplateValue: boolean;
  // The gestures the action answers besides its plain click, each as the
  // name of the action it runs.
  readonly on: Readonly<Record<GestureName, string>>;
  // The declared variables whose values say why the action cannot act, ""
  // where it can: the one its author named, and its verb's need (a `slash`
  // types into a tmux pane).
  readonly unavailable: readonly string[];
};

export type CompiledActions = ReadonlyMap<string, CompiledActionDecl>;

// [LAW:locality-or-seam] The runtime holder the `action` template function closes
// over. Populated after the engine is constructed (the func references the
// engine, the compiled actions reference the engine — the holder breaks the
// cycle). The render in progress is bound into it, so the action reads its
// session and the current value from the same view the rest of the render
// does.
export interface ActionRuntime {
  // [LAW:no-ambient-temporal-coupling] The render in progress, bound by
  // drawDsl for its synchronous walk and unbound on every exit. One compile
  // serves every render-cache entry whose config compiles alike
  // (brandon-unfiled-3248.8yp), so what it reads is the RENDER's, never the
  // compile's: read through `renderBinding`, which refuses a read with no
  // render bound rather than answering from whichever entry drew last.
  bound: RenderBinding | undefined;
  compiled: CompiledActions;
}

/** The look a render draws in, as that render resolved it. */
export interface RenderLook extends RenderPalettes {
  // [LAW:one-source-of-truth] The decor the closed bar wears — the variation
  // its rows step through and the shade its cells wear: `{{ layoutPreview }}`
  // colours its blocks and `{{ themePreview }}` its bar swatches under it, so
  // neither can show a cell in a role or shade the bar is not wearing.
  readonly decor: Decor;
}

/**
 * What a render binds into the compile it draws with: everything a template
 * function reads of the render in progress. [LAW:no-ambient-temporal-coupling]
 * It is the view's (src/dsl/parts.ts), each field a value the view's parts
 * track, and is bound for exactly as long as one draw — drawDsl binds it and
 * unbinds it on every exit — so a compile shared between render-cache entries
 * holds nothing of whichever entry drew last.
 */
export interface RenderBinding {
  /** Presentation of settings at this draw's instant. Action operands read the store. */
  readonly shownSettings?: ReadonlyMap<string, string>;
  readonly ruleSeeds?: Readonly<Record<string, string>>;
  readonly settingsAnimation?: boolean;
  readonly layerIds?: LayerIdentities;
  // [LAW:one-source-of-truth] The segment currently evaluating during this
  // draw, read by `view` actions so the panel remembers which placement opened it.
  readonly activeSegment: ActiveSegmentRef;
  // [LAW:one-source-of-truth] The store the render reads every variable from —
  // so an action reads the current values the bar shows.
  readonly store: VariableStore;
  // The depth the render draws at, its view's (SourceRegistry.drawnAt). Its
  // instant is no part of the binding: the engine's clock reads the draw in
  // progress (template-engine/engine.ts, bindClock).
  // And the session its view draws for, which every click URL names.
  readonly registry: Pick<SourceRegistry, "drawnAt" | "session">;
  // [LAW:locality-or-seam] The width the render's strip wraps to (the value
  // `term.cols` carries), so fitting a row reads no variable a config must
  // declare.
  readonly width: number;
  // [LAW:locality-or-seam] The columns the render's strip spends on a row's
  // caps (`stripChromeCols`). The picker reserves them at its pagination seam
  // — the one place that needs strip geometry, kept off the `term.cols`
  // budget every template reads.
  readonly chromeCols: number;
  // The render's intra-cell padding (resolved globals.padding): the segment
  // layout pads every line it emits, so the picker reserves 2×padding too.
  readonly padding: number;
  // The columns one more cell costs the strip beyond its content
  // (`stripSeamCols`): a disclosure body leads each row with its ✕ as a cell
  // of its own, so a row fitted inside a body reserves that cell.
  readonly seamCols: number;
  // [LAW:no-ambient-temporal-coupling] The look this render draws in and the
  // rows it lays its closed segments out in. Only the render can resolve them
  // (a `globals.palette` rule needs the payload), so drawDsl publishes the
  // look once it has, before the walk evaluates a template that reads either,
  // and neither is there while a rule is evaluated; read through
  // `renderLook` / `renderLayout`.
  readonly look: RenderLook | undefined;
  readonly layout: (() => PreviewRows) | undefined;
  // Whether a rule, not a name, chooses this slot's value in this render.
  readonly ruled: (slot: ExpressionSlot) => boolean;
}

/**
 * The binding of the render `reader` is evaluated in. Every reader runs inside
 * drawDsl's walk; [LAW:no-silent-failure] a read outside one throws, naming
 * the reader.
 */
export function renderBinding(
  runtime: ActionRuntime,
  reader: string,
): RenderBinding {
  if (runtime.bound === undefined) {
    throw new Error(
      `${reader} ran outside a render: no render bound its store and clocks`,
    );
  }
  return runtime.bound;
}

/**
 * The look of the render `reader` is evaluated in. [LAW:no-silent-failure] A
 * read before drawDsl published it throws, naming the reader.
 */
export function renderLook(runtime: ActionRuntime, reader: string): RenderLook {
  const { look } = renderBinding(runtime, reader);
  if (look === undefined) {
    throw new Error(`${reader} read the render's look before it was resolved`);
  }
  return look;
}

/**
 * The rows the render `reader` is evaluated in lays its closed segments out in
 * — `layoutRows` of the compiled tree under the walk's own visibility, built
 * lazily, since only `{{ layoutPreview }}` asks.
 */
export function renderLayout(
  runtime: ActionRuntime,
  reader: string,
): PreviewRows {
  const { layout } = renderBinding(runtime, reader);
  if (layout === undefined) {
    throw new Error(`${reader} read the render's rows before they were laid`);
  }
  return layout();
}

/**
 * Bind a render into the compile it draws with, for as long
 * as the returned handle lives (`using` at drawDsl's top). Renders are
 * synchronous, so one is bound at a time: [LAW:no-silent-failure] a second
 * bind while one is live is a reentrant render, refused rather than allowed
 * to read the other render's store.
 */
export function bindRender(
  runtime: ActionRuntime,
  binding: RenderBinding,
): Disposable {
  if (runtime.bound !== undefined) {
    throw new Error("a render bound a compile another render holds");
  }
  runtime.bound = binding;
  return {
    [disposeSymbol]: () => {
      runtime.bound = undefined;
    },
  };
}

/** A segment the layout places, with the palette it renders in. */
export interface PreviewSegment extends Omit<PlacedSegment, "settings"> {
  readonly palette: Palette;
  readonly wear: Wear;
}

/** The layout's rows, top to bottom, each its segments left to right. */
export type PreviewRows = ReadonlyArray<readonly PreviewSegment[]>;

// ─── Compilation ───────────────────────────────────────────────────────────────

// Pre-parse the copy/open templates for every action once, at config
// registration; set actions stay literal. [LAW:one-source-of-truth] parse-once,
// evaluate-many — renderAction only evaluates. `stateKeyToVar` maps a
// SessionState key → the variable a `set` on it reads back: a setting's
// `.effective` projection (SESSION_KEY_TO_EFFECTIVE_VAR), else the `state`
// variable over the key — so a set action reads its current/active value from
// the SAME value the templates read, whatever the config named the variable.
// [LAW:single-enforcer] `parse` is the config's ONE helper-aware parse closure
// (registerDslConfig owns it), not a bare engine — action copy/open templates
// resolve the same shared `{{ template "name" }}` helpers every segment does,
// through one boundary. compileActions needs only the ability to parse a source.
export function compileActions(
  parse: (src: string) => Template<RichText>,
  actions: Readonly<Record<string, ResolvedActionDecl>>,
  stateKeyToVar: ReadonlyMap<string, string>,
  // This config's per-config option domains (currently just "styles" — the
  // config's merged style names) — resolveOptionDomain checks these before
  // falling back to the global registry (themes/endcaps).
  perConfigDomains: ReadonlyMap<string, ResolvedDomain>,
  settings: ReadonlyMap<string, SettingRow>,
): CompiledActions {
  const out = new Map<string, CompiledActionDecl>();
  // Compile controls first. A deal reads its controls' availability, and
  // a composed action can use either as a member.
  const entries = Object.entries(actions);
  for (const [name, action] of [
    ...entries.filter(([, a]) => !("do" in a) && !("deal" in a)),
    ...entries.filter(([, a]) => "deal" in a),
    ...entries.filter(([, a]) => "do" in a),
  ]) {
    const compiled = compileAction(
      parse,
      name,
      action,
      stateKeyToVar,
      perConfigDomains,
      settings,
      out,
    );
    // [LAW:one-source-of-truth] The loader and the compiled entry share a
    // binding rule: a compound action is bound as its head is.
    out.set(name, {
      ...compiled,
      ...(action.animate && { animate: action.animate }),
      on: action.on ?? {},
      bindsTemplateValue: bindsTemplateValue(actions, action),
      unavailable: [
        ...(action.unavailable === undefined ? [] : [action.unavailable]),
        ...VERB_NEEDS[compiled.kind],
      ],
    });
  }
  return out;
}

// [LAW:single-enforcer] What each kind of click needs of the session by its
// verb alone, as the variables saying why it cannot act: a slash types into
// the session's tmux pane, so every slash action carries that need, the
// user's own included, and none gates itself on tmux. Total over the kinds,
// so a new verb states its need here.
const VERB_NEEDS: Readonly<
  Record<CompiledActionShape["kind"], readonly string[]>
> = {
  deal: [],
  settings: [],
  back: [],
  copy: [],
  do: [],
  "layout-op-option": [],
  "layout-op": [],
  open: [],
  view: [],
  "persist-bounded": [],
  "persist-cycle": [],
  "persist-literal": [],
  "persist-option": [],
  "preset-delete": [],
  "preset-save": [],
  redo: [],
  reset: [],
  "reset-look": [],
  revert: [],
  rewind: [],
  run: [],
  save: [],
  "set-bounded": [],
  "set-cycle": [],
  "set-int": [],
  "set-literal": [],
  "set-option": [],
  slash: [SLASH_UNAVAILABLE],
  launch: [LAUNCH_UNAVAILABLE],
  "theme-default-save": [],
  "toggle-member": [],
  undo: [],
};

// [LAW:dataflow-not-control-flow] One total fold maps each ActionDecl to its
// compiled shape — the discriminator is which key is present (set's value SOURCE
// for the three set arms; copy/open otherwise). Every arm reads only its own
// fields; a new arm is one new branch.
function compileAction(
  parse: (src: string) => Template<RichText>,
  name: string,
  action: ResolvedActionDecl,
  stateKeyToVar: ReadonlyMap<string, string>,
  perConfigDomains: ReadonlyMap<string, ResolvedDomain>,
  settings: ReadonlyMap<string, SettingRow>,
  compiled: CompiledActions,
): CompiledActionShape {
  if ("deal" in action)
    return {
      kind: "deal",
      name,
      declaration: dealDeclaration(action.deal),
      controls: (action.deal.globals ?? []).map((key) => {
        const control = compiled.get(controlApply(key));
        return control?.kind === "set-option" || control?.kind === "set-cycle"
          ? control
          : undefined;
      }),
    };
  if ("settings" in action)
    return { kind: "settings", writes: action.settings };
  if ("set" in action) {
    const stateVar = stateKeyToVar.get(action.set) ?? action.set;
    if ("to" in action) {
      return {
        kind: "set-literal",
        key: action.set,
        value: action.to,
        stateVar,
      };
    }
    if ("from" in action) {
      const domain = resolveOptionDomain(action.from, perConfigDomains);
      return {
        kind: "set-option",
        spell: actionValueSpelling("set", action.set),
        key: action.set,
        stateVar,
        options: [...domain.members],
        paletteOf: domain.paletteOf,
        labelOf: domain.labelOf,
        library: domain.library,
      };
    }
    if ("toggleMember" in action) {
      const domain = memberDomainOf(keyDomain(settings, action.set));
      if (domain === undefined)
        throw new Error(
          `toggleMember action "${name}" needs a multi-select setting at "${action.set}"`,
        );
      const key = domain.inherit?.key ?? action.set;
      return {
        kind: "toggle-member",
        key: action.set,
        domain,
        rule: { key, stateVar: stateKeyToVar.get(key) ?? key },
      };
    }
    if ("int" in action) {
      return { kind: "set-int", key: action.set, stateVar };
    }
    if ("cycle" in action) {
      return {
        kind: "set-cycle",
        name,
        key: action.set,
        stateVar,
        members: action.cycle,
      };
    }
    return {
      kind: "set-bounded",
      key: action.set,
      by: action.by,
    };
  }
  if ("persist" in action) {
    const { layer } = action;
    const stateVar =
      CONFIG_KEY_TO_EFFECTIVE_VAR.get(action.persist) ?? action.persist;
    if ("to" in action) {
      return {
        kind: "persist-literal",
        key: action.persist,
        layer,
        value: action.to,
        stateVar,
      };
    }
    if ("from" in action) {
      const domain = resolveOptionDomain(action.from, perConfigDomains);
      return {
        kind: "persist-option",
        spell: actionValueSpelling("persist", action.persist),
        key: action.persist,
        layer,
        stateVar,
        options: [...domain.members],
        paletteOf: domain.paletteOf,
        labelOf: domain.labelOf,
        library: domain.library,
      };
    }
    if ("cycle" in action) {
      return {
        kind: "persist-cycle",
        name,
        key: action.persist,
        layer,
        stateVar,
        members: action.cycle,
      };
    }
    if ("removeSegment" in action) {
      return {
        kind: "layout-op",
        key: action.persist,
        layer,
        op: { op: "remove", target: action.removeSegment },
      };
    }
    if ("insertSegment" in action) {
      return {
        kind: "layout-op",
        key: action.persist,
        layer,
        op: {
          op: "insert",
          segment: action.insertSegment,
          anchor: action.anchor,
          relation: action.relation,
        },
      };
    }
    if ("insertSegmentFrom" in action) {
      const domain = resolveOptionDomain(
        action.insertSegmentFrom,
        perConfigDomains,
      );
      return {
        kind: "layout-op-option",
        key: action.persist,
        layer,
        anchor: action.anchor,
        relation: action.relation,
        options: [...domain.members],
        paletteOf: domain.paletteOf,
        labelOf: domain.labelOf,
        library: domain.library,
      };
    }
    return {
      kind: "persist-bounded",
      key: action.persist,
      layer,
      by: action.by,
    };
  }
  if ("copy" in action) {
    return {
      kind: "copy",
      text: parseActionTemplate(parse, action.copy, name),
    };
  }
  if ("open" in action) {
    return {
      kind: "open",
      target: parseActionTemplate(parse, action.open, name),
    };
  }
  if ("view" in action) {
    return { kind: "view", segment: action.view };
  }
  if ("reset" in action) {
    return { kind: "reset", key: action.reset, layer: action.layer };
  }
  if ("slash" in action) return { kind: "slash", line: action.slash };
  if ("launch" in action) return { kind: "launch", agent: action.launch };
  if ("run" in action) {
    return {
      kind: "run",
      name,
      declaration: runDeclaration(action),
      argv: action.run.map((item) => parseActionTemplate(parse, item, name)),
      env: Object.entries(action.env).map(
        ([variable, value]) =>
          [variable, parseActionTemplate(parse, value, name)] as const,
      ),
    };
  }
  if ("undo" in action) return { kind: "undo" };
  if ("redo" in action) return { kind: "redo" };
  if ("back" in action) return { kind: "back" };
  if ("rewind" in action) return { kind: "rewind" };
  if ("revert" in action)
    return action.revert === "look"
      ? { kind: "reset-look", name }
      : { kind: "revert" };
  if ("save" in action) return { kind: "save", layer: action.layer };
  if ("preset" in action) {
    const { layer } = action;
    return action.preset === "save"
      ? { kind: "preset-save", layer }
      : {
          kind: "preset-delete",
          layer,
          name: parseActionTemplate(parse, action.name, name),
        };
  }
  if ("themeDefault" in action)
    return { kind: "theme-default-save", layer: action.layer };
  // [LAW:one-source-of-truth] A `do` is its members' clicks: each member is the
  // entry compiled for that name, so there is no second statement of what any
  // of them writes. The loader proves every name resolves; a config assembled
  // past the loader that breaks that is a wiring bug, reported by name like
  // renderAction's own miss.
  const [head, ...rest] = action.do.map((member) => {
    const c = compiled.get(member);
    if (c === undefined) {
      throw new Error(
        `action "${name}" fires "${member}", which is not declared in this config`,
      );
    }
    return c;
  });
  return { kind: "do", head: head!, rest };
}

// [LAW:dataflow-not-control-flow] The action a click PRESENTS as: a `do`
// presents as its head — its display rule, its current-state mark, the value a
// template binds — and every other action as itself. Total over every compiled
// action, so callers resolve through it unconditionally and never test for the
// `do` kind. That is what lets a `do` headed by an option action drive a
// picker: the grid reads the head, the click realizes the whole.
export function presentedAction(c: CompiledActionDecl): CompiledActionDecl {
  return c.kind === "do" ? presentedAction(c.head) : c;
}

function parseActionTemplate(
  parse: (src: string) => Template<RichText>,
  src: string,
  name: string,
): Template<RichText> {
  try {
    return parse(src);
  } catch (e) {
    throw new Error(
      `Template parse error in actions.${name}: ${(e as Error).message}`,
      { cause: e },
    );
  }
}

// ─── Rendering ───────────────────────────────────────────────────────────────

// [LAW:one-source-of-truth] Exported so the picker reads SessionState through the
// SAME boundary (has() discriminates "never written" → "").
export function readVar(store: VariableStore, name: string): string {
  // [LAW:no-defensive-null-guards] "current value may not exist" is a legitimate
  // state (the key was never written) — guard the store lookup, not a downstream
  // operation. has() is the discriminator; absence yields "".
  return store.has(name) ? varToString(store.read(name)) : "";
}

// [LAW:single-enforcer] THE decision of what a draw offers: why a click on
// `c` (bound to `member`, for an option action) cannot act in the session the
// draw is for, "" when it can, asked of the action a click realizes (a whole
// `do` included). `realize` asks it of every click a draw links, and a ring
// step asks it of each member (unavailableMembers). A click
// it withholds is still drawn, without a link, so a reader learns what it
// needs instead of finding it gone.
// [LAW:dataflow-not-control-flow] The reasons are values the store already
// derives: the variables an action names, and the one a catalogue member
// names.
export function unavailable(
  c: CompiledActionDecl,
  member: string | undefined,
  store: VariableStore,
): string {
  return member === undefined
    ? ownReason(c, store)
    : memberReasons(c, [member], store)[0]!;
}

// [LAW:one-source-of-truth] THE availability rule, over the members a draw
// lays at once (a picker's rows, a ring): why each cannot be picked, "" where
// it can. A reason the action itself names withholds every member;
// otherwise a catalogue member's own does. Read once per draw.
export function memberReasons(
  c: CompiledActionDecl,
  members: readonly string[],
  store: VariableStore,
): readonly string[] {
  const own = ownReason(c, store);
  const catalogue = catalogueOf(c);
  return members.map((m) =>
    own !== "" || catalogue === undefined
      ? own
      : memberReason(catalogue, m, store),
  );
}

// The members of a ring over `c` that a draw withholds, for a ring step's
// link to carry: the click lands on none of them.
export function unavailableMembers(
  c: CompiledActionDecl,
  members: readonly string[],
  store: VariableStore,
): readonly string[] {
  const reasons = memberReasons(c, members, store);
  return members.filter((_, i) => reasons[i] !== "");
}

function relaunchPid(store: VariableStore): string | undefined {
  const pid = readVar(store, RELAUNCH_PID_VAR);
  return /^[1-9]\d*$/.test(pid) ? pid : undefined;
}

// [LAW:single-enforcer] An explicit Juiced choice can restart and resume
// the session. The picker and inline labels must bind that same process.
export function selectionTarget(
  name: string,
  member: string,
  binding: RenderBinding,
  selection: DrawnAction,
): DrawnLink {
  if (name === controlApply(RENDERER_SETTING) && member === "juiced") {
    const pid = relaunchPid(binding.store);
    if (pid)
      return {
        kind: "attach-renderer",
        session: binding.registry.session(),
        pid,
      };
  }
  return selection;
}

// [LAW:single-enforcer] What a ring step over an option action offers, for
// every draw of its steps (a carousel's arrows, a swatches row's ◀ ? ▶): the
// member in force (none in an empty domain), the members the draw withholds,
// which each step's link carries, and whether a step leads anywhere but the
// member in force.
export function ringOffer(
  declared: CompiledActionDecl,
  apply: RingAction,
  store: VariableStore,
): {
  readonly centre: string | undefined;
  readonly unavailable: readonly string[];
  readonly moves: boolean;
} {
  const { options } = apply;
  const withheld = unavailableMembers(declared, options, store);
  // Only an explicit choice offers to restart a running session.
  const unavailable =
    apply.kind === "set-option" &&
    apply.key === RENDERER_SETTING &&
    relaunchPid(store) !== undefined
      ? [...withheld, "juiced"]
      : withheld;
  const centre: string | undefined =
    options[centreOf(options, readVar(store, apply.stateVar))];
  return {
    centre,
    unavailable,
    moves:
      centre !== undefined &&
      availableRing(options, unavailable, centre).length > 1,
  };
}

// Why `c` cannot act whatever it is bound to: the first reason any action the
// click realizes names, read no further than the first that answers.
function ownReason(c: CompiledActionDecl, store: VariableStore): string {
  const realized = c.kind === "do" ? [c, c.head, ...c.rest] : [c];
  for (const name of realized.flatMap((a) => a.unavailable)) {
    const why = reasonOf(store, name);
    if (why !== "") return why;
  }
  return "";
}

interface Catalogue {
  readonly options: readonly string[];
  readonly library: DomainLibrary;
}

// [LAW:one-source-of-truth] A catalogue is the one source of per-member
// reasons, keyed on whether the domain is one, never on a list of kinds.
function catalogueOf(c: CompiledActionDecl): Catalogue | undefined {
  const head = presentedAction(c);
  return "library" in head && head.library !== undefined
    ? { options: head.options, library: head.library }
    : undefined;
}

// Why the catalogue member `member` cannot be picked. A display that names no
// member binds none, so no member's reason is its.
function memberReason(
  { options, library }: Catalogue,
  member: string,
  store: VariableStore,
): string {
  const need = options.includes(member)
    ? library.entry(member).unavailable
    : undefined;
  return need === undefined ? "" : reasonOf(store, need);
}

// [LAW:no-silent-failure] A reason is declared wiring (the loader proves an
// action's; the bundled catalogues declare theirs), so a missing one throws
// rather than reading as "can act".
function reasonOf(store: VariableStore, name: string): string {
  return varToString(store.read(name));
}

// [LAW:parse-dont-validate] The session a click names: the view's checked id,
// the same one the payload hands `session.id`.
export function clickSession(
  runtime: ActionRuntime,
  reader: string,
): SessionId {
  return renderBinding(runtime, reader).registry.session();
}

// The current mark, as bold, and the drawn link when the draw offers one: a
// cell that cannot act is laid exactly as one that can, minus the link.
function markStyle(
  bold: boolean | undefined,
  link: DrawnLink | undefined,
): Style {
  const mark = new Style({ bold });
  return link === undefined ? mark : styleWithLink(mark, link);
}

// [LAW:single-enforcer] One link-span constructor for both action and picker
// cells — a Style carrying the drawn link, with `active` riding as bold.
export function linkFragment(
  text: string,
  link: DrawnLink | undefined,
  active: boolean,
  base?: Style,
): RichText {
  // The link and current mark ride on the cell's own colouring.
  const rt = new RichText(text, {
    style: Style.combine([base, markStyle(active, link)]),
  });
  return rt.withFormat({ overflow: "ignore", end: "" });
}

// [LAW:one-source-of-truth] The same link, laid into a cell already drawn:
// the cell's own style and each of its runs keep their colours and carry the
// click, so a cell of several colours (a name beside its swatch) is one click
// target. `current` is the current-mark an `{{ action }}` display carries: it
// makes the cell bold, and never unbolds a display its author made bold.
export function linkOver(
  cell: RichText,
  target: DrawnLink | undefined,
  current = false,
): RichText {
  const link = markStyle(current ? true : undefined, target);
  const linked = new RichTextBuilder(cell.plain, {
    end: "",
    overflow: "ignore",
    style: Style.combine([resolvedStyle(cell.style), link]),
  });
  for (const span of cell.spans) {
    linked.stylize(
      Style.combine([resolvedStyle(span.style), link]),
      span.start,
      span.end,
    );
  }
  return linked.finish();
}

// [LAW:one-source-of-truth] THE "unknown current counts as the first member"
// rule — the one resolution both the display selection and the click's step
// (centreOf) fold over. Members are ordered default-state-first, so an unset/foreign value
// renders the first display and clicks to the second member (an accordion
// sibling's path "counts as closed", a never-written toggle "counts as off").
function cycleIndex(
  c: Extract<CompiledActionDecl, { kind: "set-cycle" | "persist-cycle" }>,
  store: VariableStore,
): number {
  return centreOf(c.members, readVar(store, c.stateVar));
}

// [LAW:dataflow-not-control-flow] The single total projection of a compiled action
// onto (effect, active) — the click's wire effect plus whether this region is the
// current selection. The template supplies `display` (the clickable text) and an
// optional `boundValue` (an option picker binds each option's value); the action
// declaration supplies everything else. Consumers never re-switch on the action
// kind: this fold is the one place the union is matched.
//   • set-literal: writes its fixed value; active when the key already holds it.
//   • set-option:  writes boundValue ?? display (the bound option); active when
//                  the key already holds it (the picker's current-mark).
//   • set-bounded: emits a RELATIVE step-state nudge (key + signed by); never
//                  reads current and never "active". The wrap + bounds + the
//                  unset seed are applied at APPLY time by the daemon handler
//                  reading live state, not snapshotted into the link here.
//   • copy/open:   one copy/open effect of the evaluated template; never active.
// [LAW:dataflow-not-control-flow] The template scope is an input only the copy/
// open arms consume, so it is built WHERE consumed (buildScope snapshots
// store.names() into a Set per call — paying it for a set-* region, e.g. every
// cell of an option picker, is pure waste). set-* arms read individual vars
// directly. This is data locality, not a control-flow guard: the scope simply
// flows into the arms that need it.
function boundWrite(
  binding: RenderBinding,
  ...[verb, session, role, ...payload]: Parameters<typeof configWriteEffect>
): DrawnEffect {
  return configWriteEffect(
    verb,
    session,
    role,
    ...payload,
    ...layerGuard(binding.layerIds, role),
  );
}

function realizeEffects(
  c: CompiledActionDecl,
  display: string,
  boundValue: string | undefined,
  binding: RenderBinding,
  sessionId: SessionId,
): { effects: readonly DrawnEffect[]; active: boolean } {
  const result = actionEffects(c, display, boundValue, binding, sessionId);
  return {
    ...result,
    effects: reelEffects(result.effects, c.animate, binding),
  };
}

// The whole click journals once. A compound link carries a single marker and
// the ruled names of its draw, even when several of its members request a reel.
function reelEffects(
  effects: readonly DrawnEffect[],
  declared: SettingsAnimation | undefined,
  binding: RenderBinding,
): readonly DrawnEffect[] {
  if (binding.settingsAnimation === false) return effects;
  const animate = declared ?? effects.find((effect) => effect.animate)?.animate;
  if (!animate) return effects;
  const ruleSeeds = binding.ruleSeeds;
  return effects.map((effect, i) => {
    if (i === 0) return { ...effect, animate, ...(ruleSeeds && { ruleSeeds }) };
    if (!effect.animate) return effect;
    const { animate: _animate, ruleSeeds: _seeds, ...step } = effect;
    return step;
  });
}

function actionEffects(
  c: CompiledActionDecl,
  display: string,
  boundValue: string | undefined,
  binding: RenderBinding,
  sessionId: SessionId,
): { effects: readonly DrawnEffect[]; active: boolean } {
  const { store } = binding;
  switch (c.kind) {
    case "deal": {
      const frame = c.controls.flatMap((control) => {
        if (!control) return ["", "[]"];
        const members =
          "options" in control ? control.options : control.members;
        return [
          ruledName(binding, control),
          spellUnavailable(unavailableMembers(control, members, store)),
        ];
      });
      return {
        active: false,
        effects: [
          {
            verb: VERB_RING_STATE,
            args: [sessionId, c.name, DEAL_STEP, c.declaration, ...frame],
          },
        ],
      };
    }
    case "settings":
      return {
        active: false,
        effects: [
          {
            verb: VERB_SET_STATE,
            args: [sessionId, ...settingWritePairs(c.writes)],
          },
        ],
      };
    case "set-literal": {
      const current = readVar(store, c.stateVar);
      return {
        effects: [{ verb: VERB_SET_STATE, args: [sessionId, c.key, c.value] }],
        active: current === c.value,
      };
    }
    case "set-option": {
      const value = c.spell(boundValue ?? display);
      const current = readVar(store, c.stateVar);
      return {
        effects: [{ verb: VERB_SET_STATE, args: [sessionId, c.key, value] }],
        active: current === value,
      };
    }
    case "toggle-member": {
      // Only a rule's result belongs to this frame. Named selections and all
      // session picks are re-read when the click arrives. [LAW:no-ambient-temporal-coupling]
      const member = boundValue ?? display;
      if (!c.domain.isMember(member))
        throw new Error(
          `toggleMember for "${c.key}": unknown member "${member}" (have: ${c.domain.members.join(", ")})`,
        );
      const seed = ruledName(binding, c.rule);
      return {
        effects: [
          {
            verb: VERB_TOGGLE_MEMBER,
            args: [sessionId, c.key, member, seed],
          },
        ],
        active: false,
      };
    }
    case "set-int": {
      // The render binds the integer to write (a picker's page nav passes the
      // target page as boundValue; a bare `{{ action }}` passes its display).
      // [LAW:no-silent-failure] A bare `{{ action }}` on a set-int MUST render a
      // NUMERIC display (the manual "open at page 0" pattern: `{{ action "openMenu"
      // "0" }}`) — the display IS the value written, and the int gate
      // (makeIntValidator) rejects a non-integer at click with a loud "must be an
      // integer" BAD_REQUEST. There is no load-time check because the display is a
      // template evaluated at render (it may be dynamic), so the shape is enforced
      // at the wire, not silently coerced. active when the key already holds it.
      const value = boundValue ?? display;
      const current = readVar(store, c.stateVar);
      return {
        effects: [{ verb: VERB_SET_STATE, args: [sessionId, c.key, value] }],
        active: current === value,
      };
    }
    // [LAW:one-source-of-truth] A cycle is a ring step of one: the link names
    // the action and the step, and the click resolves where the key stands and
    // which member is next (ring-state / ring-config). The ring rule the draw's
    // display reads (centreOf) is the click's, so the two agree about order.
    case "set-cycle":
    case "persist-cycle":
      return {
        effects: realizeRing(
          c,
          c,
          c.name,
          stepOffset(1),
          unavailableMembers(c, c.members, binding.store),
          [],
          binding,
          sessionId,
        ),
        active: false,
      };
    case "set-bounded": {
      // [LAW:one-source-of-truth] Emit a RELATIVE nudge — the irreducible intent
      // (key + signed delta), never an absolute target derived from a render-time
      // snapshot of `current`. The daemon's step-state handler reads live state,
      // applies the wrap against the registry's bounds, and writes through the
      // single range gate. So the link is byte-identical across renders and N
      // rapid clicks each accumulate (the idempotent absolute-write bug is gone).
      return {
        effects: [
          {
            verb: VERB_STEP_STATE,
            args: [sessionId, c.key, String(c.by)],
          },
        ],
        active: false,
      };
    }
    case "copy":
      return {
        effects: [
          {
            verb: VERB_COPY,
            args: [evaluatePlain(c.text, buildScope(store))],
          },
        ],
        active: false,
      };
    case "open":
      return {
        effects: [
          {
            verb: VERB_OPEN_VSCODE,
            args: [evaluatePlain(c.target, buildScope(store))],
          },
        ],
        active: false,
      };
    case "view": {
      const trigger = binding.activeSegment.current?.panelTrigger ?? null;
      return {
        effects: [
          {
            verb: VERB_SET_STATE,
            args: [
              sessionId,
              PANEL_VIEWING,
              encodePanelTarget(c.segment, trigger),
            ],
          },
        ],
        active: false,
      };
    }
    // [LAW:one-source-of-truth] The persist-* arms mirror set-*'s realization
    // verbatim (same literal/option/cycle/bounded semantics), only the wire
    // verb differs (VERB_SET_CONFIG/VERB_STEP_CONFIG instead of
    // VERB_SET_STATE/VERB_STEP_STATE) — the daemon-side handler is what makes
    // the write durable, not the click itself.
    case "persist-literal": {
      const current = readVar(store, c.stateVar);
      return {
        effects: [
          boundWrite(
            binding,
            VERB_SET_CONFIG,
            sessionId,
            c.layer,
            c.key,
            c.value,
          ),
        ],
        active: current === c.value,
      };
    }
    case "persist-option": {
      const value = c.spell(boundValue ?? display);
      const current = readVar(store, c.stateVar);
      return {
        effects: [
          boundWrite(
            binding,
            VERB_SET_CONFIG,
            sessionId,
            c.layer,
            c.key,
            value,
          ),
        ],
        active: current === value,
      };
    }
    case "persist-bounded": {
      return {
        effects: [
          boundWrite(
            binding,
            VERB_STEP_CONFIG,
            sessionId,
            c.layer,
            c.key,
            String(c.by),
          ),
        ],
        active: false,
      };
    }
    case "reset":
      return {
        effects: [
          boundWrite(binding, VERB_RESET_CONFIG, sessionId, c.layer, c.key),
        ],
        active: false,
      };
    // [LAW:one-source-of-truth] No key to carry — the click just says "step
    // the history", and which entry moves is entirely server-side state
    // (never wire input, so there is nothing here to gate). Never "active":
    // a history step is a one-shot trigger, not a current-selection toggle.
    case "undo":
      return {
        effects: [{ verb: VERB_UNDO, args: [sessionId] }],
        active: false,
      };
    case "redo":
      return {
        effects: [{ verb: VERB_REDO, args: [sessionId] }],
        active: false,
      };
    case "back":
      return {
        effects: [{ verb: VERB_BACK, args: [sessionId] }],
        active: false,
      };
    // One-shot, like undo: which steps it takes back is server-side state.
    case "rewind":
      return {
        effects: [{ verb: VERB_REWIND, args: [sessionId] }],
        active: false,
      };
    case "revert":
      return {
        effects: [{ verb: VERB_REVERT, args: [sessionId] }],
        active: false,
      };
    case "reset-look":
      return {
        effects: [
          {
            verb: VERB_RING_STATE,
            args: [sessionId, c.name, RESET_LOOK_STEP],
          },
        ],
        active: false,
      };
    // [LAW:no-silent-failure] A save that asks writes the layer its click
    // binds, and one drawn without a layer to bind is the author's error,
    // said on the bar — never a write to some layer it did not name.
    case "save": {
      const layer = c.layer === "ask" ? layerRoleOf(boundValue) : c.layer;
      if (layer === null)
        throw new Error(
          `a save that asks which layer it writes binds the layer as its value — {{ action "<save>" "💾 project" "project" }} — and ${boundValue === undefined ? "none was bound" : `${JSON.stringify(boundValue)} is not one of ${LAYER_ROLES.join(", ")}`}`,
        );
      return {
        effects: [boundWrite(binding, VERB_SAVE, sessionId, layer)],
        active: false,
      };
    }
    // Never "active": one-shot triggers, like save.
    case "preset-save":
      return {
        effects: [boundWrite(binding, VERB_SAVE_PRESET, sessionId, c.layer)],
        active: false,
      };
    case "theme-default-save":
      return {
        effects: [
          boundWrite(binding, VERB_SAVE_THEME_DEFAULT, sessionId, c.layer),
        ],
        active: false,
      };
    case "preset-delete":
      return {
        effects: [
          boundWrite(
            binding,
            VERB_DELETE_PRESET,
            sessionId,
            c.layer,
            evaluatePlain(c.name, buildScope(store)),
          ),
        ],
        active: false,
      };
    // Never "active": typing a command is a one-shot trigger.
    case "slash":
      return {
        effects: [{ verb: VERB_SLASH, args: [sessionId, c.line] }],
        active: false,
      };
    // Never "active": a launch is a one-shot trigger.
    case "launch":
      return {
        effects: [{ verb: VERB_LAUNCH, args: [sessionId, c.agent] }],
        active: false,
      };
    // [LAW:one-source-of-truth] The one evaluation of a run: here, in the
    // draw, as copy's text is. The host signs the captured evaluation when it
    // publishes the frame, so the click runs what the bar showed.
    // Never "active": a run is a one-shot trigger.
    case "run": {
      const scope = buildScope(store);
      const evaluated = {
        run: c.argv.map((item) => evaluatePlain(item, scope)),
        env: Object.fromEntries(
          c.env.map(([variable, value]) => [
            variable,
            evaluatePlain(value, scope),
          ]),
        ),
      };
      return {
        effects: [
          {
            kind: "run",
            session: sessionId,
            action: c.name,
            declaration: c.declaration,
            evaluated,
          },
        ],
        active: false,
      };
    }
    // [LAW:one-source-of-truth] The op is fixed at compile time (see
    // compileAction) — the click just delivers it. `apply-layout-op`'s
    // handler does read-current-append-write (see verbs/index.ts), unlike
    // persist-literal's plain overwrite, so it is its own verb rather than
    // VERB_SET_CONFIG. Never "active": a structural edit is a one-shot
    // trigger, not a current-selection toggle.
    case "layout-op":
      return {
        effects: [
          boundWrite(
            binding,
            VERB_APPLY_LAYOUT_OP,
            sessionId,
            c.layer,
            c.key,
            encodeLayoutOp(c.op),
          ),
        ],
        active: false,
      };
    case "do": {
      // [LAW:single-enforcer] The members' effects, head first, concatenated.
      // Each member is the link it would be alone: a write the template binds,
      // or a step the click resolves against the state it finds. A run of
      // adjacent state writes (set and cycle steps) resolves against the state
      // the click found, so none reads what an earlier member of the run
      // leaves; a step after any other kind of member reads what that left.
      // Nothing here makes them one transaction — the daemon's dispatch joins
      // adjacent session writes into one batch, for this producer and every
      // other.
      const head = realizeEffects(
        c.head,
        display,
        boundValue,
        binding,
        sessionId,
      );
      return {
        effects: [
          ...head.effects,
          ...c.rest.flatMap(
            (m) =>
              realizeEffects(m, display, undefined, binding, sessionId).effects,
          ),
        ],
        active: head.active,
      };
    }
    // [LAW:one-source-of-truth] The picked option (boundValue ?? display — the
    // SAME resolution persist-option uses) becomes the op's `segment`; anchor/
    // relation are the compiled literals. Same wire shape a literal layout-op
    // emits, so the daemon's apply-layout-op handler and undo/redo need no
    // knowledge of where the segment name came from. Never "active": a
    // structural edit is a one-shot trigger, not a current-selection toggle.
    case "layout-op-option": {
      const segment = boundValue ?? display;
      const op: LayoutOp = {
        op: "insert",
        segment,
        anchor: c.anchor,
        relation: c.relation,
      };
      return {
        effects: [
          boundWrite(
            binding,
            VERB_APPLY_LAYOUT_OP,
            sessionId,
            c.layer,
            c.key,
            encodeLayoutOp(op),
          ),
        ],
        active: false,
      };
    }
  }
}

// [LAW:one-source-of-truth] The name a key's read-back variable holds while a
// RULE chooses the key's value, else nothing. A rule's answer exists only in a
// render, so a click cannot read it from the session; the link carries it, for
// exactly as long as no pick or name decides the key. Everywhere else the
// click reads the key itself, and the link is the same whatever the key holds.
export function ruledName(
  binding: RenderBinding,
  head: { readonly key: string; readonly stateVar: string },
): string {
  const slot = EXPRESSION_SLOT_OF_KEY.get(head.key);
  return slot !== undefined && binding.ruled(slot)
    ? readVar(binding.store, head.stateVar)
    : "";
}

// The option actions a ring steps: a value written to the session or to a
// layer's file, over a list of options.
export type RingAction = Extract<
  CompiledActionDecl,
  { kind: "set-option" | "persist-option" }
>;

// [LAW:single-enforcer] What a click on `c` is in this draw: its effects, or
// why it cannot act here. Every site that draws a click realizes it here, so
// none can link a click without the answer: a region, its gestures, a
// picker's rows, a carousel's label, a menu's trigger.
export type Realized = { readonly active: boolean } & (
  | { readonly offered: true; readonly effects: readonly DrawnEffect[] }
  | { readonly offered: false; readonly why: string }
);

export function realize(
  c: CompiledActionDecl,
  display: string,
  boundValue: string | undefined,
  binding: RenderBinding,
  sessionId: SessionId,
): Realized {
  const { effects, active } = realizeEffects(
    c,
    display,
    boundValue,
    binding,
    sessionId,
  );
  const why = unavailable(c, boundValue ?? display, binding.store);
  return why === ""
    ? { offered: true, effects, active }
    : { offered: false, why, active };
}

// Only the swatch's paint reads a passing member. Click targets and offer
// checks continue to use the effective member or the option the author bound.
export function displayedOption(
  binding: RenderBinding,
  apply: RingAction,
  effective: string,
): string {
  const key =
    apply.kind === "persist-option"
      ? (CONFIG_KEY_TO_SETTING.get(apply.key) ?? apply.key)
      : apply.key;
  return binding.shownSettings?.get(key) ?? effective;
}

// The link a realized click draws, built from its effects by `link`, or none
// where it cannot act: the cell is drawn as it would be, minus the link.
export const linkWhereOffered = <L>(
  r: Realized,
  link: (effects: readonly DrawnEffect[]) => L,
): L | undefined => (r.offered ? link(r.effects) : undefined);

// Why a realized click cannot act, "" where it can.
export const whyNotOffered = (r: Realized): string => (r.offered ? "" : r.why);

// What a ring step can head: an option action, or a cycle over its members.
type RingHead =
  | RingAction
  | Extract<CompiledActionDecl, { kind: "set-cycle" | "persist-cycle" }>;

// [LAW:one-source-of-truth] A step through an option action's ring, as the
// link carries it: the action's name and the step, never the option the step
// lands on. Where it lands is read when the click arrives, from the value the
// key holds then (ring-state / ring-config, src/renderer/verbs/index.ts), so a
// terminal that keeps the link it found when the mouse last moved still lands
// one step per click. A key a rule chooses holds no name the click can read,
// so the link also carries the name the draw wore (ruledName). It carries the
// members the draw withholds too (`unavailable`, from unavailableMembers): why
// a member cannot act is a fact only the draw holds (a window helper's reason
// reaches no click), so the step lands on none of them. `turn` is the page
// cursor to turn to the page holding the option landed on (`pageKey,
// pageLayout`), or nothing.
//
// `declared` is the action the click presents as, `head` the ring it steps:
// a `do` steps through its head's ring, and its other members ride behind as
// they always have.
export function realizeRing(
  declared: CompiledActionDecl,
  head: RingHead,
  name: string,
  step: OptionStep,
  unavailable: readonly string[],
  turn: readonly string[],
  binding: RenderBinding,
  sessionId: SessionId,
  animate = declared.animate ?? head.animate,
): readonly DrawnEffect[] {
  const ring = [
    spellStep(step),
    ruledName(binding, head),
    spellUnavailable(unavailable),
    ...turn,
    ...(binding.layerIds === undefined ||
    (!isSettingKey(head.key) && !head.kind.startsWith("persist"))
      ? []
      : [`@key=${head.key}`]),
  ];
  const stepped: DrawnEffect =
    head.kind === "set-option" || head.kind === "set-cycle"
      ? { verb: VERB_RING_STATE, args: [sessionId, name, ...ring] }
      : boundWrite(
          binding,
          VERB_RING_CONFIG,
          sessionId,
          head.layer,
          name,
          ...ring,
        );
  const followers = declared.kind === "do" ? declared.rest : [];
  return reelEffects(
    [
      stepped,
      ...followers.flatMap(
        (member) =>
          realizeEffects(member, "", undefined, binding, sessionId).effects,
      ),
    ],
    animate,
    binding,
  );
}

// [LAW:dataflow-not-control-flow] Which text a region shows is a pure function
// of (action kind, bound displays, current state). A cycle binds one display per
// member positionally (the toggle/N-state-cycler form: `{{ action "t" "▸" "▾"
// }}`) or one static display for all states; every other kind binds one display
// plus an optional boundValue (the option-picker form). Wrong arity is an author
// error surfaced loudly at render (the bar's diagnostics show it), never a
// silently dropped argument.
function selectDisplay(
  name: string,
  action: CompiledActionDecl,
  displays: readonly RichText[],
  store: VariableStore,
): { display: RichText; boundValue: string | undefined } {
  if (displays.length === 0) {
    throw new Error(`action "${name}" needs a display (the clickable text)`);
  }
  if (action.kind === "set-cycle" || action.kind === "persist-cycle") {
    // [LAW:single-enforcer] The arity rule and the pick are the disclosure
    // primitive's, not this file's — `{{ menu }}` resolves its own trigger
    // through the same function over its `[closed, member]` cycle, so the two
    // disclosure kinds cannot disagree about what a display binding means.
    const display = pickCycleDisplay(
      `action "${name}"`,
      displays,
      action.members.length,
      cycleIndex(action, store),
    );
    return { display, boundValue: undefined };
  }
  if (displays.length > 2) {
    throw new Error(
      `action "${name}" takes a display and an optional bound value, got ${displays.length} arguments (per-state displays are a cycle action's form)`,
    );
  }
  return { display: displays[0]!, boundValue: displays[1]?.plain };
}

// [LAW:no-defensive-null-guards] The loader validates every `{{ action "x" }}`
// and `{{ unavailable "x" }}` reference resolves to a declared action, and
// compileActions compiled every declared action for THIS config's engine. A
// miss is a caller/wiring bug.
function declaredAction(
  runtime: ActionRuntime,
  name: string,
): CompiledActionDecl {
  const declared = runtime.compiled.get(name);
  if (!declared) {
    throw new Error(`action "${name}" is not declared in this config`);
  }
  return declared;
}

// Realize a named action against the live state into ONE clickable RichText. The
// `action` template function delegates here.
export function renderAction(
  name: string,
  displays: readonly RichText[],
  runtime: ActionRuntime,
): RichText {
  const declared = declaredAction(runtime, name);
  const binding = renderBinding(runtime, `action "${name}"`);
  const { store } = binding;
  // [LAW:dataflow-not-control-flow] DISPLAY selection reads the action the
  // click presents as, while REALIZATION is handed the declaration itself — a
  // `do` realizes as every member, and that belongs to the one fold that owns
  // the union.
  const { display, boundValue } = selectDisplay(
    name,
    presentedAction(declared),
    displays,
    store,
  );
  const sessionId = clickSession(runtime, `action "${name}"`);
  const clicked = realize(
    declared,
    display.plain,
    boundValue,
    binding,
    sessionId,
  );
  // [LAW:one-source-of-truth] A gesture's effects are realized by the same
  // fold as the click's, against the same state, so each link delivers what
  // the frame drew for it; a gesture that cannot act here is not bound.
  const realized = Object.fromEntries(
    Object.entries(declared.on).flatMap(([gesture, target]) => {
      const effects = linkWhereOffered(
        realize(
          runtime.compiled.get(target)!,
          display.plain,
          boundValue,
          binding,
          sessionId,
        ),
        (e) => e,
      );
      return effects === undefined ? [] : [[gesture, effects]];
    }),
  );
  // Hover is no gesture a pane presses: it is what a click means in hover
  // mode, so the region's published gestures never carry it. A region binding
  // none (or one that cannot act) makes itself the hovered one, a write of
  // the draw's own that no author withholds.
  const { [HOVER]: hoverBinding, ...gestures } = realized;
  const hover =
    hoverBinding ??
    realizeEffects(
      runtime.compiled.get(HOVER_REGION)!,
      name,
      name,
      binding,
      sessionId,
    ).effects;
  // [LAW:dataflow-not-control-flow] A click that cannot act here is drawn as
  // its author bound it, current mark included, with no link: the region
  // stays, and the template says why with `{{ unavailable }}` once, not once
  // per button.
  const link = linkWhereOffered(clicked, (effects) =>
    selectionTarget(
      name,
      boundValue ?? display.plain,
      binding,
      actionTarget(effects, undefined, { name, gestures, hover }),
    ),
  );
  // [LAW:one-source-of-truth] The region carries what a click means in every
  // mode, and nothing here reads the mode or the surface: those are one
  // draw's, and a cell is drawn once for every lane that shows it. The one
  // step that picks a link by them is src/render/click-mode-frame.ts.
  return linkOver(display, link, clicked.active);
}

// ─── FuncMap entry ─────────────────────────────────────────────────────────────

// [LAW:dataflow-not-control-flow] One func; the action NAME selects which declared
// effect fires, the trailing values are the bound displays. For most kinds that
// is the clickable display plus an optional boundValue (absent ⇒ the option IS
// the display's text, the common picker form `{{ action "applyTheme" . }}`); for
// a cycle it is one display per member (the current member's display renders)
// or one static display. A display is text or drawn content (text lifts to it),
// so a swatch can be the click: `{{ action "open" (swatch "applyTheme") }}`.
// Returns T (RichText), the single fragment go-template-js emits for
// `{{ action … }}`.
//
// [LAW:one-way-deps] The caller injects this FuncMap into createCcCandybarEngine
// (capabilities-over-context) so the generic engine never imports the action
// feature.
export function actionFuncs(runtime: ActionRuntime): FuncMap {
  return {
    action: {
      fn: (name: string, ...displays: RichText[]) =>
        renderAction(name, displays, runtime),
      argTypes: ["string", "liftable"],
      arity: { kind: "variadic" },
      returnType: "T",
    },
    // Why a click on the named action (bound to a member, for a catalogue)
    // cannot act in this session, "" when it can: the same answer that leaves
    // its region unlinked, for the template to say beside it. Without a member
    // it is why the action cannot act whatever it binds. Go templates have no
    // optional parameter, so the member is the variadic tail.
    unavailable: {
      fn: (name: string, ...tail: string[]) => {
        const [member, ...surplus] = tail;
        refuseSurplus(`unavailable "${name}"`, ["member"], surplus);
        return unavailable(
          declaredAction(runtime, name),
          member,
          renderBinding(runtime, `unavailable "${name}"`).store,
        );
      },
      argTypes: ["string", "string"],
      arity: { kind: "variadic" },
      returnType: "string",
    },
  };
}
