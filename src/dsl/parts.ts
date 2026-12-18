import type { LayerIdentities } from "../config/config-snapshot.js";
// [LAW:one-source-of-truth] A view's parts (brandon-unfiled-3248.8ro6, step
// 6): every template a draw evaluates — a layout node's `when`, a placement's
// own `when`, the gate of the body it hangs, its `bg:` and `fg:`, its body, its
// lead and trail, each globals rule, and the rows `{{ layoutPreview }}` lays
// out — held as a derived value of the store the view draws from. A part that
// reads the instant is a projection, derived by every draw; every other part
// keeps its answer until something it read changes. So a frame drawn between
// data changes evaluates the parts that read the instant and nothing else.
//
// [LAW:no-ambient-temporal-coupling] Everything a part reads is something it
// tracks: the store's values through the view's one scope, and the draw's own
// facts — the strip's geometry, the preset, the look, and the palette and
// region the walk draws a placement in — as observables each draw writes
// before it reads a part. A write of what was already there changes nothing,
// so a frame drawn from what the last one was drawn from wakes no part.
//
// The set is closed upward, as the variables' is (projections.ts): a part that
// reads a projection part is one — a body reads its segment's colours, and its
// lead and trail read whether the body opened.

import type { FanSettings } from "../themes/harmony-settings.js";
import type { WebMotion } from "../bar-window/motion.js";
import { disposeSymbol } from "../utils/dispose-symbol.js";
import {
  compareStructural,
  observable,
  runInAction,
  untracked,
  type IObservableValue,
} from "mobx";
import type {
  ColorDepth,
  ColorRgba,
  Palette,
  RichText,
  Style,
  Timeline,
} from "@promptctl/rich-js";
import type { Template } from "@promptctl/go-template-js";
import type { Derived, VariableStore } from "../var-system/store.js";
import {
  found,
  resolvePath,
  type Resolved,
  type SourceRegistry,
} from "../var-system/sources.js";
import type { Instant } from "../utils/instant.js";
import {
  evaluatePlain,
  hearClockReads,
  requireDrawInput,
  timedAnswer,
  validClockReads,
  withDrawInputs,
  type ClockReads,
} from "../template-engine/engine.js";
import { buildScope, placementScope } from "../template-engine/scope.js";
import { is, sameBy } from "../utils/same.js";
import { gateOf, resolveSegmentColors } from "../template-engine/index.js";
import { HIDDEN, SHOWN, type Gate } from "../template-engine/layout.js";
import {
  inSegment,
  outsideSegments,
  type ActiveSegmentRef,
  type Drop,
} from "../render/active-segment.js";
import {
  bindRender,
  type ActionRuntime,
  type PreviewRows,
  type RenderBinding,
  type RenderLook,
} from "../render/action.js";
import { closeCell, stateCell } from "../render/band-style.js";
import { QUALIFIED_LOOK } from "../config/placement-identity.js";
import { arrangedSegment } from "../config/edit-chrome.js";
import { isReservedName } from "../config/reserved-names.js";
import {
  placementPalette,
  placementWear,
  transposedPalette,
} from "../themes/palette-resolvers.js";
import {
  decideRuleResult,
  drawnDepth,
  isColorCompatibility,
  ruleFloorMessage,
  selectedPlacementStyle,
  type ColorCompatibility,
  type Decided,
  type ExpressionSlot,
  type Selection,
  type SlotDomain,
  type SlotDomains,
  type SlotValues,
} from "../themes/policy.js";
import {
  drawProjectionAt,
  SHOWN_INPUTS,
  slotAt,
} from "../config/payload-inputs.js";
import { CONFIG_KEY_TO_EFFECTIVE_VAR } from "../config/setting-projections.js";
import type { Selections, ViewSource } from "./view-source.js";
import {
  bandFor,
  decorationFor,
  sameDecor,
  sameDisclosure,
  sameRegion,
  type Disclosure,
  type Region,
} from "../themes/decor.js";
import {
  layoutRows,
  placementGates,
  within,
  type CompiledNode,
  type CompiledSegment,
  type CompiledSegmentNode,
  type EvaluatedSegment,
  type PlacementParts,
  type PlacementSettings,
  type SegmentStyles,
  type Visibility,
} from "./node-registry.js";
import { readPending, type PendingRead } from "../var-system/types.js";

// A globals rule as the compile parsed it: the paths it was written at, and
// its template.
export interface CompiledRule {
  readonly where: string;
  readonly template: Template<RichText>;
}

// What of a compile its parts are evaluated from.
export interface PartsSource {
  readonly activeSegment: ActiveSegmentRef;
  // The templates that read the instant, and whether the layout does.
  readonly instant: ReadonlySet<Template<RichText>>;
  readonly layoutReadsInstant: boolean;
  // Each slot's rules, by source, and the domain each slot's rule names a
  // member of.
  readonly globalExpressions: ReadonlyMap<
    ExpressionSlot,
    ReadonlyMap<string, CompiledRule>
  >;
  readonly domains: SlotDomains;
  // The runtime the compile's template functions read the render through.
  readonly runtime: ActionRuntime;
}

// [LAW:types-are-the-program] What a slot wears once settled: the member and
// what it denotes, the `rule` warning a miss or a failure carries, and the
// variable a pending answer reads.
export interface Settled<T> {
  readonly decided: Decided<T>;
  readonly warning: string | null;
  readonly pending: PendingRead | null;
}

// [LAW:types-are-the-program] What a selection slot holds in a view: a
// selection a higher rung decided; a rule that reads no instant, settled and
// kept until what it read changes; or a rule that reads the instant, which
// each draw settles (`per-draw`).
export type SlotState<T> =
  | { readonly kind: "decided" | "kept"; readonly settled: Settled<T> }
  | { readonly kind: "per-draw"; readonly rule: CompiledRule };

// A slot's parts in a view: its state, the settling of its per-draw rule at
// the draw in progress, and what a rule last settled on.
interface SlotPart<T> {
  readonly state: Derived<SlotState<T>>;
  readonly draw: (rule: CompiledRule) => Settled<T>;
  readonly worn: (rule: CompiledRule) => Settled<T>;
}

// [LAW:types-are-the-program] The selection each slot reads, keyed by slot, so
// a slot's selection carries the value its domain denotes.
const slotSelections = (
  selections: Selections,
): { readonly [S in ExpressionSlot]: Selection<SlotValues[S]> } => ({
  palette: selections.theme,
  style: selections.style,
  effect: selections.effect,
});

// Where the depth every contrast floor reads is set.
const COLOR_PATH = CONFIG_KEY_TO_EFFECTIVE_VAR.get("colorCompatibility")!;
const COLOR_FLOOR: ColorCompatibility = "truecolor";

// What a view's parts read of the draw before its first: nothing a part may
// read outside a draw, so any value serves.
const UNDRAWN: DrawFacts = {
  width: 0,
  chromeCols: 0,
  padding: 0,
  seamCols: 0,
  settingsAnimation: undefined,
  layerIds: undefined,
};

// The draw's own facts a part may read beside the store.
export interface DrawFacts {
  readonly settingsAnimation?: boolean;
  readonly layerIds?: LayerIdentities;
  readonly width: number;
  readonly chromeCols: number;
  readonly padding: number;
  readonly seamCols: number;
}

// What a globals rule evaluated to: the name it wrote, not yet — it reads
// `variable`, whose source has not answered — or why it threw.
export type RuleOutcome =
  | { readonly kind: "named"; readonly name: string }
  | ({ readonly kind: "pending" } & PendingRead)
  | { readonly kind: "failed"; readonly error: string };

// A derivation's answer, its throw included: a part that throws throws again
// at every read of that answer, as a kept one does.
type Answer<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: unknown };

function answerOf<T>(deriver: () => T): Answer<T> {
  try {
    return { ok: true, value: deriver() };
  } catch (error) {
    return { ok: false, error };
  }
}

function unwrap<T>(answer: Answer<T>): T {
  if (answer.ok) return answer.value;
  throw answer.error;
}

// [LAW:one-type-per-behavior] A value no template computes, read as a part is.
const always = <T>(value: T): Derived<T> => ({ read: () => value });

const sameKnobs = sameBy<FanSettings>({
  harmonySpread: is,
  harmonyCount: is,
  harmonyRun: is,
});

const sameLook = sameBy<RenderLook>({
  basePalette: is,
  palette: is,
  decor: sameDecor,
});

// Where the walk draws a placement: the palette its colours resolve from, and
// the region its decoration is dealt by.
interface Where {
  readonly palette: Palette;
  readonly region: Region;
}

export class ViewParts {
  // How many parts have derived since the view's first draw: what one draw
  // adds is how many of its parts it evaluated.
  evaluated = 0;
  // [LAW:one-source-of-truth] The view's one scope. Its names are the
  // store's when it is built, at the view's first draw: a view declares
  // every variable before it is drawn.
  readonly scope: object;
  readonly binding: RenderBinding;
  private readonly facts: DrawFacts;
  private readonly ruledNames = observable<{
    theme?: string;
    style?: string;
    effect?: string;
  }>({ theme: undefined, style: undefined, effect: undefined }, undefined, {
    deep: false,
  });
  private readonly look = observable.box<RenderLook | undefined>(undefined, {
    deep: false,
    equals: (a, b) => a !== undefined && b !== undefined && sameLook(a, b),
  });
  // [LAW:one-source-of-truth] The draw's harmony knobs, compared by value so
  // a draw that leaves them alone changes nothing that reads them. Published
  // with the look, which the layout reads first.
  private readonly knobs = observable.box<FanSettings | undefined>(undefined, {
    deep: false,
    equals: (a, b) => a !== undefined && b !== undefined && sameKnobs(a, b),
  });
  private readonly layout: Derived<PreviewRows>;
  private readonly layoutRoot = observable.box<CompiledNode | undefined>(
    undefined,
    { deep: false },
  );
  // [LAW:no-ambient-temporal-coupling] A globals rule is evaluated before the
  // draw resolves its look — the look is what the rules decide — so while one
  // is, the binding has neither look nor layout to give: a read is refused by
  // name (renderLook, renderLayout), never answered with the last draw's.
  // Read outside every kept part but the rule's own, which always runs here.
  private readonly phase = { ruling: false };
  private readonly gates = new Map<Template<RichText>, Derived<Gate>>();
  private readonly placements = new WeakMap<
    CompiledSegmentNode,
    PlacementParts
  >();
  private readonly rules = new Map<Template<RichText>, Derived<RuleOutcome>>();
  private readonly slots: {
    readonly [S in ExpressionSlot]: SlotPart<SlotValues[S]>;
  };
  // [LAW:one-source-of-truth] What the view draws from (`bind`): its inputs
  // and its slots read it as it stands, never a copy a draw wrote.
  private readonly view: IObservableValue<ViewSource>;
  private readonly presentation = observable.box<
    | {
        readonly settings: ReadonlyMap<string, string>;
        readonly selections: Selections;
      }
    | undefined
  >(undefined, { deep: false });
  private readonly terminalWidth = observable.box<number | null>(null);
  // The draw in progress's own facts — the payload fields its instant answers
  // (DRAW_PROJECTIONS): read by the projections over them, which only a draw
  // reads.
  private projected: unknown = undefined;

  constructor(
    private readonly store: VariableStore,
    readonly registry: SourceRegistry,
    readonly source: PartsSource,
    view: ViewSource,
  ) {
    this.view = observable.box(view, { deep: false });
    this.slots = {
      palette: this.slotPart("palette"),
      style: this.slotPart("style"),
      effect: this.slotPart("effect"),
    };
    this.scope = buildScope(store);
    // [LAW:one-source-of-truth] The depth the view draws at: kept over its
    // payload's `colorCompatibility.effective`, so a part measuring a floor
    // moves when the setting does, and never when a source is rebound with
    // the same one.
    this.depth = store.derive("drawn depth", "computed", () => {
      const said = this.inputAt(COLOR_PATH);
      return said.kind === "found" &&
        typeof said.value === "string" &&
        isColorCompatibility(said.value)
        ? said.value
        : COLOR_FLOOR;
    });
    const drawn = observable(UNDRAWN, undefined, { deep: false });
    this.facts = drawn;
    const look = this.look;
    // Only a reel link reads this projection. Its immutable snapshot can
    // outlive the view that drew it and be shared by every link in the draw.
    const seeds = store.derive("drawn rule names", "computed", () => {
      const { theme, style, effect } = this.ruledNames;
      return theme || style || effect
        ? {
            ...(theme && { theme }),
            ...(style && { style }),
            ...(effect && { effect }),
          }
        : undefined;
    });
    const phase = this.phase;
    const layout = (): PreviewRows => this.layout.read();
    const presentation = this.presentation;
    this.binding = {
      get shownSettings() {
        return presentation.get()?.settings;
      },
      store,
      registry,
      get width() {
        return drawn.width;
      },
      get chromeCols() {
        return drawn.chromeCols;
      },
      get settingsAnimation() {
        return drawn.settingsAnimation;
      },
      get ruleSeeds() {
        return phase.ruling ? undefined : seeds.read();
      },
      get layerIds() {
        return drawn.layerIds;
      },
      get padding() {
        return drawn.padding;
      },
      get seamCols() {
        return drawn.seamCols;
      },
      get look() {
        return phase.ruling ? undefined : look.get();
      },
      get layout() {
        return phase.ruling ? undefined : layout;
      },
      ruled: (slot) =>
        slotSelections(this.selections())[slot].kind !== "decided",
    };
    this.layout = this.drawPart("layout", source.layoutReadsInstant, () => {
      // [LAW:one-source-of-truth] The preview reads the same compiled root
      // the draw selected, including any samples it placed in the flow.
      const root = this.layoutRoot.get();
      if (root === undefined)
        throw new Error("The draw's layout was read before it was selected");
      return layoutRows(root, (node) => this.shown(node)).map((row) =>
        row.flatMap(({ name: placedName, address, settings }) => {
          const name = arrangedSegment(placedName);
          return name === undefined
            ? []
            : [
                {
                  name,
                  address,
                  palette: this.paletteForPlacement(settings),
                  wear: placementWear(
                    settings.variation,
                    settings.shade,
                    () => this.knobs.get()!,
                  ),
                },
              ];
        }),
      );
    });
    // [LAW:single-enforcer] The registry's inputs, and its depth, are derived
    // through the view's one source. [LAW:no-ambient-temporal-coupling] Bound
    // last: binding reruns, in its action, every cache policy already declared
    // over an input, and one reaching a rule reads this view's binding.
    const session = store.derive(
      "view session",
      "computed",
      () => this.view.get().session,
    );
    registry.bindInputs({
      session: () => session.read(),
      read: (path) => this.inputAt(path),
      run: (digest) => this.view.get().run(digest),
      env: (name) => this.view.get().env(name),
      drawnAt: () => drawnDepth(this.colorCompatibility()),
    });
  }

  // What the view draws from: a session view's source is bound once; a caller
  // drawing a fixed payload binds each.
  bind(view: ViewSource): void {
    runInAction(() => this.view.set(view));
  }

  // [LAW:one-source-of-truth] Only paint and an explicit shown read observe
  // the frame's choices. Variables, rules and action operands keep their source.
  withShown<T>(
    settings: ReadonlyMap<string, string>,
    selections: Selections,
    draw: () => T,
  ): T {
    return runInAction(() => {
      const previous = this.presentation.get();
      this.presentation.set({ settings, selections });
      try {
        return draw();
      } finally {
        this.presentation.set(previous);
      }
    });
  }

  displayed<S extends ExpressionSlot>(
    slot: S,
    effective: Decided<SlotValues[S]>,
  ): Decided<SlotValues[S]> {
    const frame = this.presentation.get();
    const choice = frame && slotSelections(frame.selections)[slot];
    return choice?.kind === "decided" ? choice : effective;
  }

  // [LAW:no-ambient-temporal-coupling] An older request's terminal width is
  // visible to the templates in this draw only. Restore it before the outer
  // action ends so subscription reactions see the canonical view's inputs.
  withTerminalWidth<T>(width: number, draw: () => T): T {
    return runInAction(() => {
      const before = this.terminalWidth.get();
      this.terminalWidth.set(width);
      try {
        return draw();
      } finally {
        this.terminalWidth.set(before);
      }
    });
  }

  // The selections in force.
  selections(): Selections {
    return this.view.get().selections();
  }

  // The draw's facts, before it reads a part, and the payload fields its own
  // instant answers.
  private readonly drawInputs = new Map<string, IObservableValue<Resolved>>();
  private readonly timedParts = new Map<() => void, ClockReads>();
  private readonly fittedPaths = new Set<string>();
  private readingPaths = this.fittedPaths;
  private readonly fittedRules = new Map<ExpressionSlot, CompiledRule>();

  // [LAW:one-source-of-truth] Only the draw projections requested by this
  // view can change what a fitted scene shows between feed wakes.
  fittedProjections(): (next: unknown) => boolean {
    const held = Array.from(
      this.fittedPaths,
      (path) => [path, this.drawInputs.get(path)!.get()] as const,
    );
    const rules = Array.from(this.fittedRules, ([slot, rule]) => {
      const read = () => this.slots[slot].worn(rule);
      const settled = read();
      return () => settled === read();
    });
    return (next) =>
      rules.every((current) => current()) &&
      held.every(([path, prior]) =>
        compareStructural(prior, resolvePath(next, path)),
      );
  }

  draw(
    facts: DrawFacts,
    projected: unknown,
    at: Instant,
    timeline: Timeline,
  ): void {
    this.projected = projected;
    this.fittedPaths.clear();
    this.fittedRules.clear();
    runInAction(() => {
      Object.assign(this.facts, facts);
      for (const [path, input] of this.drawInputs)
        input.set(resolvePath(projected, path));
      for (const [expire, reads] of this.timedParts) {
        if (!validClockReads(reads, at, timeline)) {
          this.timedParts.delete(expire);
          expire();
        }
      }
    });
  }

  // [LAW:dataflow-not-control-flow] The value at a payload path, by who
  // answers it: a selection's `.effective` its slot, a field of the instant
  // the draw in progress, every other the view's payload.
  private inputAt(path: string): Resolved {
    const shown = SHOWN_INPUTS.get(path);
    if (shown) {
      requireDrawInput(path);
      const value = this.presentation.get()?.settings.get(shown.sessionKey);
      return value === undefined
        ? this.inputAt(shown.effectiveVar)
        : found(value);
    }
    const slot = slotAt(path);
    if (slot !== undefined) return found(this.slotName(slot));
    if (drawProjectionAt(path) !== undefined) {
      requireDrawInput(path);
      this.readingPaths.add(path);
      let input = this.drawInputs.get(path);
      if (!input) {
        input = observable.box(resolvePath(this.projected, path), {
          deep: false,
          equals: compareStructural,
        });
        this.drawInputs.set(path, input);
      }
      return input.get();
    }
    if (path === "term.cols") {
      const width = this.terminalWidth.get();
      if (width !== null) return found(width);
    }
    return resolvePath(this.view.get().payload(), path);
  }

  // The depth the view's colour setting draws at: its floor while the payload
  // has not said, or says something no depth is.
  private readonly depth: Derived<ColorCompatibility>;
  colorCompatibility(): ColorCompatibility {
    return this.depth.read();
  }

  // A selection slot's state.
  slot<S extends ExpressionSlot>(slot: S): SlotState<SlotValues[S]> {
    return this.slots[slot].state.read();
  }

  // Settles a slot's per-draw rule at the draw in progress.
  drawSlot<S extends ExpressionSlot>(
    slot: S,
    rule: CompiledRule,
  ): Settled<SlotValues[S]> {
    this.fittedRules.set(slot, rule);
    return this.slots[slot].draw(rule);
  }

  // [LAW:one-source-of-truth] A selection slot's parts: a decided selection
  // as it stands, or its rule settled in the slot's domain. A rule that reads
  // no instant is kept: settled in the turn what it reads changes, so a cache
  // policy over the slot's `.effective` re-runs then, never at a draw. A rule
  // that reads the instant is settled by each draw. Both settle against what
  // that rule last settled on, which is what its pending answer keeps.
  private slotPart<S extends ExpressionSlot>(slot: S): SlotPart<SlotValues[S]> {
    type State = SlotState<SlotValues[S]>;
    const domain = this.source.domains[slot];
    const unsettled: Settled<SlotValues[S]> = {
      decided: domain.floor,
      warning: null,
      pending: null,
    };
    // [LAW:one-source-of-truth] What each rule last settled on, kept or
    // per-draw alike: the one memory a pending answer reads. Keyed by the
    // rule, so a rule that is pending wears only its own last answer and warning,
    // never another's — a preset's rule after another preset's, or a rule
    // after a pick. It lives as long as the view, across state writes, as
    // the rule it remembers does.
    const settledBy = observable.map<CompiledRule, Settled<SlotValues[S]>>(
      undefined,
      { deep: false },
    );
    const worn = (rule: CompiledRule): Settled<SlotValues[S]> =>
      settledBy.get(rule) ?? unsettled;
    const draw = (rule: CompiledRule): Settled<SlotValues[S]> => {
      // A pending rule keeps its last decision. The previous answer is
      // history here; only callers of worn() subscribe to changed decisions.
      const previous = untracked(() => worn(rule));
      const settled = settleRule(
        domain,
        rule.where,
        this.rule(rule.template),
        previous,
      );
      if (sameSettled(previous, settled)) return previous;
      runInAction(() => settledBy.set(rule, settled));
      return settled;
    };
    const settle = (): State => {
      const selection = slotSelections(this.selections())[slot];
      if (selection.kind === "decided")
        return {
          kind: "decided",
          settled: { decided: selection, warning: null, pending: null },
        };
      const rule = compiledRule(this.source, slot, selection.source);
      return this.source.instant.has(rule.template)
        ? { kind: "per-draw", rule }
        : { kind: "kept", settled: draw(rule) };
    };
    // [LAW:one-source-of-truth] A state equal to the one held IS that one:
    // a source rebound with the same selections (a fixed payload drawn
    // again) moves no reader of the slot.
    let held: State | undefined;
    const state = this.store.derive(`slot ${slot}`, "computed", (): State => {
      const next = settle();
      if (held === undefined || !sameSlot(held, next)) held = next;
      return held;
    });
    return { state, draw, worn };
  }

  // The name a slot's `.effective` reads: what it settled on, or what its
  // per-draw rule last settled on.
  slotName(slot: ExpressionSlot): string {
    const state = this.slot(slot);
    if (state.kind !== "per-draw") return state.settled.decided.name;
    requireDrawInput(slot + ".effective");
    return this.slots[slot].worn(state.rule).decided.name;
  }

  // [LAW:one-source-of-truth] Both the bar and its layout preview read this
  // palette. A pin traditionally wears its raw theme. An explicit style
  // transposes the local base exactly once, including when it is the bar's base.
  paletteForPlacement(settings: PlacementSettings): Palette {
    const bar = this.look.get()!;
    const style = selectedPlacementStyle(settings[QUALIFIED_LOOK.paletteStyle]);
    if (style === null) return placementPalette(settings.theme, bar.palette);
    return transposedPalette(
      placementPalette(settings.theme, bar.basePalette),
      this.source.domains.style.named(style)!.value,
    );
  }

  // The look the draw resolved, before its walk.
  publishLook(
    root: CompiledNode,
    look: RenderLook,
    knobs: FanSettings,
    theme?: string,
    style?: string,
    effect?: string,
  ): void {
    runInAction(() => {
      this.layoutRoot.set(root);
      this.look.set(look);
      this.knobs.set(knobs);
      this.ruledNames.theme = theme;
      this.ruledNames.style = style;
      this.ruledNames.effect = effect;
    });
  }

  // A layout node's `when` under its parent's visibility. A gate reads only
  // the view scope, so reflowed containers can reuse its existing part.
  gate(node: CompiledNode, parent: Visibility = SHOWN): Gate {
    const { when } = node;
    if (parent.kind === "hidden" || when === undefined) return parent;
    let part = this.gates.get(when);
    if (part === undefined) {
      part = this.drawPart("when", this.readsInstant(when), () =>
        outsideSegments(this.source.activeSegment, () =>
          gateOf(when, this.scope),
        ),
      );
      this.gates.set(when, part);
    }
    return within(parent, part.read());
  }

  placement(node: CompiledSegmentNode): PlacementParts {
    let parts = this.placements.get(node);
    if (parts === undefined) {
      const segment = node.segment;
      parts =
        "literal" in segment
          ? literalPlacement(this, node, segment.literal)
          : new Placement(this, node, segment);
      this.placements.set(node, parts);
    }
    return parts;
  }

  rule(template: Template<RichText>): RuleOutcome {
    let part = this.rules.get(template);
    if (part === undefined) {
      part = this.derive(
        "rule",
        this.readsInstant(template),
        (): RuleOutcome => {
          this.phase.ruling = true;
          // [LAW:no-ambient-temporal-coupling] A kept rule settles outside any
          // draw, in the turn what it read changes: the compile's functions
          // read this view's binding there too, as they do in its draw. Inside
          // its own draw the binding is already its own; while another view's
          // draw holds the compile, binding throws, by name.
          const bound =
            this.source.runtime.bound === this.binding
              ? null
              : bindRender(this.source.runtime, this.binding);
          try {
            return {
              kind: "named",
              name: evaluatePlain(template, this.scope),
            };
          } catch (e) {
            const pending = readPending(e);
            return pending !== undefined
              ? {
                  kind: "pending",
                  variable: pending.variable,
                }
              : {
                  kind: "failed",
                  error: e instanceof Error ? e.message : String(e),
                };
          } finally {
            bound?.[disposeSymbol]();
            this.phase.ruling = false;
          }
        },
      );
      this.rules.set(template, part);
    }
    return part.read();
  }

  readsInstant(...templates: ReadonlyArray<Template<RichText> | undefined>) {
    return templates.some(
      (template) => template !== undefined && this.source.instant.has(template),
    );
  }

  // [LAW:single-enforcer] MobX tracks every part’s data. A part that can
  // read the clock also tracks the time and timeline its executed branch
  // used. Cached children contribute those observations to their caller.
  drawPart<T>(
    name: string,
    readsInstant: boolean,
    deriver: () => T,
  ): Derived<T> {
    return this.derive(name, readsInstant, () => withDrawInputs(deriver));
  }

  // A globals rule also serves source keys outside a draw. Only a declared
  // per-draw rule may observe draw inputs, through its tracked clock reader.
  private derive<T>(
    name: string,
    readsInstant: boolean,
    deriver: () => T,
  ): Derived<T> {
    const paths = new Set<string>();
    const counted = (): T => {
      this.evaluated++;
      const parent = this.readingPaths;
      this.readingPaths = paths;
      paths.clear();
      try {
        return deriver();
      } finally {
        this.readingPaths = parent;
      }
    };
    // A kept part can contribute to a new fit without being evaluated. Replay
    // what its last evaluation read, including the reads of any kept children.
    const withPaths = (part: Derived<T>): Derived<T> => ({
      read: () => {
        try {
          return part.read();
        } finally {
          for (const path of paths) this.readingPaths.add(path);
        }
      },
    });
    if (!readsInstant)
      return withPaths(this.store.derive(`part ${name}`, "computed", counted));
    const version = observable.box(0);
    let generation = 0;
    const expire = () => version.set(++generation);
    const part = this.store.derive(`part ${name}`, "computed", () => {
      version.get();
      const answer = timedAnswer(() => answerOf(counted));
      const { reads } = answer;
      if (
        reads.instant !== undefined ||
        reads.requiresDate ||
        reads.timeline ||
        reads.validFrom > -Infinity ||
        reads.validUntil < Infinity
      )
        this.timedParts.set(expire, reads);
      else this.timedParts.delete(expire);
      return answer;
    });
    return withPaths({
      read() {
        const { value, reads } = part.read();
        hearClockReads(reads);
        return unwrap(value);
      },
    });
  }

  // [LAW:one-source-of-truth] Count the base preset's visible content with
  // the draw's gates, following open bodies even under a reserved trigger.
  // Arrange's name label stands for the same content as its live segment.
  countVisibleContent(root: CompiledNode): number {
    const count = (node: CompiledNode, parent: Visibility): number => {
      const gate = this.gate(node, parent);
      if (gate.kind === "hidden") return 0;
      if (node.kind === "container") {
        if (gate.kind === "failed") return 0;
        return node.children.reduce(
          (sum, child) => sum + count(child, gate),
          0,
        );
      }
      const name = arrangedSegment(node.name);
      const own = Number(name !== undefined && !isReservedName(name));
      if (gate.kind === "failed") return own;
      const visible = placementGates(gate, this.placement(node));
      if (visible.kind === "hidden") return 0;
      const body = node.opens?.body;
      return visible.kind === "visible" && visible.body.kind === "shown" && body
        ? own + count(body, visible.gate)
        : own;
    };
    return count(root, SHOWN);
  }

  // [LAW:one-source-of-truth] The walk's visibility less edit chrome, which
  // the rows a layout lays out are drawn by: a node's `when`, then a
  // segment's own — and a segment either `when` of which throws is SHOWN,
  // because the walk draws an error cell exactly there, where a container
  // whose `when` throws draws nothing. A `when` not answered yet is shown,
  // and under it a segment as its own `when` says, as the walk asks it. Edit
  // mode's `+`/`-` and reset banner are affordances over the arrangement, not
  // part of it, while a name label stands in for its segment
  // (`arrangedSegment`).
  private shown(node: CompiledNode): boolean {
    const gate = this.gate(node);
    if (node.kind === "container")
      return gate.kind === "shown" || gate.kind === "pending";
    if (arrangedSegment(node.name) === undefined) return false;
    if (gate.kind === "hidden") return false;
    if (gate.kind === "failed") return true;
    return this.placement(node).gate().kind !== "hidden";
  }
}

type ViewsOf = PartsSource & {
  readonly views: WeakMap<VariableStore, ViewParts>;
};

// [LAW:single-enforcer] The one way a store becomes a view of the compile
// `source`: its parts are made at its first bind, after every variable is
// declared, and kept in the compile's `views`; each bind names what the view
// draws from.
export function bindView(
  source: ViewsOf,
  store: VariableStore,
  registry: SourceRegistry,
  view: ViewSource,
): ViewParts {
  const parts = source.views.get(store);
  if (parts !== undefined) {
    parts.bind(view);
    return parts;
  }
  const made = new ViewParts(store, registry, source, view);
  source.views.set(store, made);
  return made;
}

// The view's parts for a store a source was bound to.
// [LAW:no-silent-failure] A store drawn before anything said what it draws
// from has no inputs to read: a caller bug, named.
export function partsOf(source: ViewsOf, store: VariableStore): ViewParts {
  const parts = source.views.get(store);
  if (parts === undefined) {
    throw new Error(
      "a store was drawn before its view was bound (bindView): its inputs have no source",
    );
  }
  return parts;
}

const sameSlot = <T>(a: SlotState<T>, b: SlotState<T>): boolean =>
  a.kind === "per-draw"
    ? b.kind === "per-draw" && a.rule === b.rule
    : b.kind === a.kind && sameSettled(a.settled, b.settled);

const sameSettled = <T>(a: Settled<T>, b: Settled<T>): boolean =>
  a.decided.name === b.decided.name &&
  a.decided.value === b.decided.value &&
  a.warning === b.warning &&
  a.pending?.variable === b.pending?.variable;

// [LAW:single-enforcer] THE settling of a rule's outcome in its slot's
// domain, for a kept rule and a per-draw rule alike: the name it wrote,
// decided there; a failure, the floor with its warning; a pending answer,
// what the slot wore with that warning still — its floor before anything
// settled, with nothing to report — pending on the variable it read.
function settleRule<T>(
  domain: SlotDomain<T>,
  where: string,
  outcome: RuleOutcome,
  worn: Settled<T>,
): Settled<T> {
  switch (outcome.kind) {
    case "named":
      return {
        ...decideRuleResult(domain, outcome.name, where),
        pending: null,
      };
    case "pending":
      // Only what the read found: the variable it is pending on.
      return {
        ...worn,
        pending: { variable: outcome.variable },
      };
    case "failed":
      return {
        decided: domain.floor,
        warning: ruleFloorMessage(
          where,
          domain,
          `the rule failed — ${outcome.error}`,
        ),
        pending: null,
      };
  }
}

// [LAW:no-defensive-null-guards] The compile parses every rule the resolution
// can hand a view; a miss is drift between the two readers of `isExpression`.
export function compiledRule(
  source: Pick<PartsSource, "globalExpressions">,
  slot: ExpressionSlot,
  rule: string,
): CompiledRule {
  const compiled = source.globalExpressions.get(slot)?.get(rule);
  if (compiled === undefined) {
    throw new Error(
      `the ${slot} rule ${JSON.stringify(rule)} reached the view but no compiled ` +
        `template exists — the compile and the resolution disagree about isExpression`,
    );
  }
  return compiled;
}

// One placement's parts in a view.
class Placement implements PlacementParts {
  // What the walk hands each part: where it draws the placement, then what
  // the colours and the body evaluated to.
  private readonly where = inlet(
    sameBy<Where>({ palette: is, region: sameRegion }),
  );
  private readonly ground = inlet(
    sameBy<{ colours: Dealt; bodyOpen: boolean }>({
      colours: sameDealt,
      bodyOpen: is,
    }),
  );
  private readonly opened = inlet(
    sameBy<{ colours: Dealt; open: boolean }>({
      colours: sameDealt,
      open: is,
    }),
  );
  private readonly ownGate: Derived<Gate>;
  private readonly open: Derived<Gate>;
  private readonly colours: Derived<Colours>;
  private readonly body: Derived<Body>;
  private readonly affixes: Derived<Affixes>;

  constructor(
    view: ViewParts,
    node: CompiledSegmentNode,
    seg: CompiledSegment,
  ) {
    const ref = view.source.activeSegment;
    // [LAW:one-source-of-truth] Every template of THIS placement — its
    // segment's `when`, `bg:`, `fg:`, body, and edit mode's lead and trail —
    // reads this placement's settings; the gate of the body it hangs reads
    // the view's scope, as the body's own nodes do.
    const scope = placementScope(view.scope, node.settings, node.shownSettings);
    const { when, bg, fg, template } = seg;
    const { lead, trail } = node;
    const opens = node.opens?.open;
    this.ownGate =
      when === undefined
        ? always<Gate>(SHOWN)
        : view.drawPart(
            `${node.placement.id} when`,
            view.readsInstant(when),
            () => outsideSegments(ref, () => gateOf(when, scope)),
          );
    this.open =
      opens === undefined
        ? always<Gate>(HIDDEN)
        : view.drawPart(
            `${node.placement.id} body gate`,
            view.readsInstant(opens),
            () => outsideSegments(ref, () => gateOf(opens, view.scope)),
          );
    this.colours = view.drawPart(
      `${node.placement.id} colours`,
      view.readsInstant(bg, fg),
      () => {
        const { palette, region } = this.where.get();
        return coloursOf(
          ref,
          node,
          palette,
          region,
          view.registry.drawnAt(),
          bg,
          fg,
          scope,
        );
      },
    );
    this.body = view.drawPart(
      `${node.placement.id} body`,
      view.readsInstant(template),
      () => {
        const { colours, bodyOpen } = this.ground.get();
        return bodyOf(ref, node, colours, template, bodyOpen, scope);
      },
    );
    this.affixes =
      lead === undefined && trail === undefined
        ? always(NO_AFFIXES)
        : view.drawPart(
            `${node.placement.id} affixes`,
            view.readsInstant(lead, trail),
            () => {
              const { colours, open } = this.opened.get();
              return affixesOf(ref, node, colours, open, lead, trail, scope);
            },
          );
  }

  gate(): Gate {
    return this.ownGate.read();
  }

  bodyGate(): Gate {
    return this.open.read();
  }

  // [LAW:dataflow-not-control-flow] The parts in their one order, each handed
  // what the one before it evaluated to: the colours, then the body over its
  // ground, then the lead and trail over what the body opened.
  evaluate(palette: Palette, region: Region): EvaluatedSegment {
    this.where.set({ palette, region });
    const colours = this.colours.read();
    this.ground.set({ colours, bodyOpen: this.open.read().kind === "shown" });
    const body = this.body.read();
    this.opened.set({ colours, open: body.open });
    return evaluated(colours, body, this.affixes.read());
  }
}

// [LAW:no-ambient-temporal-coupling] What one part hands the next, through the
// walk: a box it fills with the value and the next part reads, compared by
// what that part reads of it — so a part kept across frames is not woken by a
// neighbour that is derived at every draw and answers alike, as it would be
// were it to read that neighbour itself. The walk fills each before the part
// reading it is read.
function inlet<T>(same: (a: T, b: T) => boolean) {
  const box = observable.box<T | undefined>(undefined, {
    deep: false,
    equals: (a, b) => a !== undefined && b !== undefined && same(a, b),
  });
  return {
    set: (value: T): void => runInAction(() => box.set(value)),
    // [LAW:no-defensive-null-guards] Filled before it is read (above).
    get: (): T => box.get()!,
  };
}

const sameHex = (a: ColorRgba, b: ColorRgba): boolean => a.hex === b.hex;

// Whether two colourings deal a body and its affixes alike: everything they
// can read of it — its record, its ground, and the band it opens.
const sameDealt = sameBy<Dealt>({
  palette: is,
  drawnAt: is,
  tint: sameHex,
  text: sameHex,
  bg: sameHex,
  disclosure: sameDisclosure,
});

// ─── What a placement's templates evaluate to ─────────────────────────────────

// The colours a placement's closed cell is drawn in: what its region dealt it
// in its palette at the depth drawn, and its `bg:`/`fg:` resolved over that.
interface Colours {
  readonly palette: Palette;
  readonly drawnAt: ColorDepth;
  readonly tint: ColorRgba;
  readonly text: ColorRgba;
  readonly disclosure: Disclosure;
  // The resolved background: the authored `bg:`, else the tint.
  readonly bg: ColorRgba;
  readonly style: Style;
}

// [LAW:types-are-the-program] What of its colours a placement's body and its
// lead and trail are handed: all but the closed cell's style, which the walk
// alone reads — so they read nothing `sameDealt` does not compare.
type Dealt = Omit<Colours, "style">;

interface Body {
  readonly motion?: WebMotion;
  readonly fragments: readonly RichText[];
  readonly drops: readonly Drop[];
  // [LAW:one-source-of-truth] Open is the PRESENCE of something under the
  // segment: a dropped menu body, known only once the body has evaluated, or
  // an open disclosure body. The walk picks the cell's Style by this value.
  readonly open: boolean;
}

interface Affixes {
  readonly motion?: WebMotion;
  readonly lead: readonly RichText[];
  readonly trail: readonly RichText[];
  readonly drops: readonly Drop[];
}

// The segment's record as its region deals it, its background `bg`.
function placeOf(
  node: CompiledSegmentNode,
  colours: Omit<Colours, "bg" | "style">,
) {
  return {
    placement: node.placement,
    palette: colours.palette,
    disclosure: colours.disclosure,
    tint: colours.tint,
    text: colours.text,
  };
}

// The band the segment opens, read the one way for the background `{{ bgOf }}`
// sees and every Style it can wear.
const bandOf = (colours: Dealt) =>
  bandFor(colours.palette, colours.disclosure, colours.drawnAt);

// [LAW:one-source-of-truth] What the segment is dealt is ONE `decorationFor`
// read of its region (src/themes/decor.ts): the tint its closed cell wears and
// the disclosure it opens, so the cell, the band it drops, and the body hung
// under it cannot disagree about their hue. Its `bg:` resolves first and its
// `fg:` may ask about it (resolveSegmentColors).
function coloursOf(
  ref: ActiveSegmentRef,
  node: CompiledSegmentNode,
  palette: Palette,
  region: Region,
  drawnAt: ColorDepth,
  bg: Template<RichText> | undefined,
  fg: Template<RichText> | undefined,
  scope: object,
): Colours {
  const dealt = {
    palette,
    drawnAt,
    ...decorationFor(palette, region, drawnAt),
  };
  return inSegment(ref, placeOf(node, dealt), (active) => {
    const style = resolveSegmentColors(active, drawnAt, bg, fg, scope);
    // [LAW:no-defensive-null-guards] resolveSegmentColors publishes the
    // background before it returns.
    return { ...dealt, bg: active.bg!, style };
  });
}

// `{{ bgOf }}` reads the ground the text is drawn on: an open segment wears its
// band's state colour, not its closed background. An open disclosure body is
// known before the body evaluates, so the body reads it too; a dropped menu is
// known only after, so the lead and trail — evaluated last — read the final
// ground either way. A band is read only where something hangs open under the
// segment.
function bodyOf(
  ref: ActiveSegmentRef,
  node: CompiledSegmentNode,
  colours: Dealt,
  template: Template<RichText>,
  bodyOpen: boolean,
  scope: object,
): Body {
  return inSegment(ref, placeOf(node, colours), (active) => {
    active.bg = bodyOpen ? bandOf(colours).state : colours.bg;
    const fragments = template.evaluate(scope);
    return {
      fragments,
      motion: active.motion,
      drops: active.drops,
      open: active.drops.length > 0 || bodyOpen,
    };
  });
}

function affixesOf(
  ref: ActiveSegmentRef,
  node: CompiledSegmentNode,
  colours: Dealt,
  open: boolean,
  lead: Template<RichText> | undefined,
  trail: Template<RichText> | undefined,
  scope: object,
): Affixes {
  return inSegment(ref, placeOf(node, colours), (active) => {
    active.bg = open ? bandOf(colours).state : colours.bg;
    return {
      lead: lead?.evaluate(scope) ?? [],
      trail: trail?.evaluate(scope) ?? [],
      motion: active.motion,
      drops: active.drops,
    };
  });
}

const NO_AFFIXES: Affixes = { lead: [], trail: [], drops: [] };

// [LAW:carrying-cost] A literal has no template subscriptions to keep. The
// weak placement cache lets these parts go with the layout that asked for it.
function literalPlacement(
  view: ViewParts,
  node: CompiledSegmentNode,
  fragments: readonly RichText[],
): PlacementParts {
  const body: Body = { fragments, drops: [], open: false };
  return {
    gate: () => SHOWN,
    bodyGate: () => HIDDEN,
    evaluate: (palette, region) => {
      const colours = coloursOf(
        view.source.activeSegment,
        node,
        palette,
        region,
        view.registry.drawnAt(),
        undefined,
        undefined,
        view.scope,
      );
      return evaluated(colours, body, NO_AFFIXES);
    },
  };
}

// Every Style a placement coloured `colours` can wear. A band is read only
// where one is worn, so a closed cell pays nothing for one.
function stylesOf(colours: Colours): SegmentStyles {
  const { palette, drawnAt, disclosure } = colours;
  return {
    closed: colours.style,
    get trigger() {
      return stateCell(palette, bandOf(colours).state, drawnAt);
    },
    get band() {
      return stateCell(palette, bandOf(colours).plane, drawnAt);
    },
    get close() {
      return closeCell(palette, bandOf(colours).state, drawnAt);
    },
    disclosure,
  };
}

function evaluated(
  colours: Colours,
  body: Body,
  affixes: Affixes,
): EvaluatedSegment {
  return {
    styles: stylesOf(colours),
    motion:
      body.motion && affixes.motion
        ? { ...body.motion, ...affixes.motion }
        : (body.motion ?? affixes.motion),
    fragments: body.fragments,
    lead: affixes.lead,
    trail: affixes.trail,
    drops: [...body.drops, ...affixes.drops],
    open: body.open,
  };
}

// A segment's templates evaluated once, kept nowhere: what a broken
// placement's edit buttons are drawn from.
export function evaluateOnce(
  ref: ActiveSegmentRef,
  node: CompiledSegmentNode,
  palette: Palette,
  region: Region,
  drawnAt: ColorDepth,
  body: Template<RichText>,
  scope: object,
): EvaluatedSegment {
  const colours = coloursOf(
    ref,
    node,
    palette,
    region,
    drawnAt,
    undefined,
    undefined,
    scope,
  );
  return evaluated(
    colours,
    bodyOf(ref, node, colours, body, false, scope),
    NO_AFFIXES,
  );
}

// The styles a placement's region deals it in `palette`, its `bg:` and `fg:`
// unread: what a cell with no authored colours wears, and so what a placement
// whose value is not answered yet wears — a pending value states no meaning for
// a `bg:` to paint — closed, or as the trigger of the body it hangs open.
export function decoratedStyles(
  ref: ActiveSegmentRef,
  node: CompiledSegmentNode,
  palette: Palette,
  region: Region,
  drawnAt: ColorDepth,
): SegmentStyles {
  return stylesOf(
    coloursOf(ref, node, palette, region, drawnAt, undefined, undefined, {}),
  );
}
