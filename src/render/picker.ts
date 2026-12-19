// [LAW:locality-or-seam] A `{{ picker "applyAction" "pageAction" closeOnPick
// paged }}` call renders a width-fit grid of option cells over the action table:
// each option cell APPLIES the named option action (and, when closeOnPick, also
// resets the named page action's key in the SAME atomic write); ✕/←/→ navigate
// the page cursor. The picker is a pure RENDER helper — it owns no state and no
// new gate. It references two ALREADY-declared, ALREADY-gated actions by name
// (the apply set-option → its option domain + the theme key's allow-list gate;
// the page set-int → the page key's int gate), so the rendered clicks and the
// wire gate share one source: the action table.
//
// [LAW:one-type-per-behavior] There is no `menu`/`picker` TYPE — a picker is
// content a segment template pulls in, exactly like `action`. This is the
// successor to the deleted menu/buttons widget runtime: the same `paginate` fold
// and ←/→/✕ projection, re-expressed over named actions instead of a widget union.
//
// [LAW:dataflow-not-control-flow] Paged vs wrap is ONE value, not a mode: the
// `paged` flag selects the available width passed to `paginate` (term.cols vs
// Infinity). Infinite width ⇒ one page ⇒ one long cell, which its row divides
// across lines (src/render/fill.ts); finite ⇒ a sliced page with ←/→. The same
// fold, same emit pipeline; the width value selects the shape.
//
// [LAW:one-way-deps] Lives in render/ (depends on template-engine/ + ./action.js),
// injected into the engine by the caller (registerDslConfig hands pickerFuncs in
// as data). The generic engine never imports this module.

import { RichText, Style, type ColorRgba } from "@promptctl/rich-js";
import type { FuncMap } from "@promptctl/go-template-js";
import { VERB_SET_STATE, VERB_TURN_PAGE } from "../click/wire.js";
import { pageHolding, pageMapOf, pageShown, spellPageMap } from "./page-map.js";
import {
  actionTarget,
  type DrawnAction,
  type DrawnEffect,
} from "./drawn-link.js";
import {
  presentedAction,
  linkFragment,
  linkOver,
  realize,
  clickSession,
  readVar,
  ruledName,
  renderBinding,
  renderLook,
  linkWhereOffered,
  whyNotOffered,
  type Realized,
  type ActionRuntime,
  type CompiledActionDecl,
} from "./action.js";
import { DISCLOSURE_GLYPH_CLOSE } from "../config/glyph-library.js";
import { PAGE_HOLDING_CURRENT } from "../config/menu-keys.js";
import { closeOn } from "./band-style.js";
import { optionPaint, type ItemPaint } from "./option-paint.js";
import { controlApply } from "../config/setting-control.js";
import { RELAUNCH_PID_VAR } from "../config/lanes.js";
import { sanitizeText } from "./diagnostic-text.js";
import { fitCells, libraryLayout, type LibraryPageLayout } from "./library.js";
import { refuseSurplus } from "../template-engine/optional-tail.js";
import {
  requireActiveSegment,
  type ActiveSegmentRef,
} from "./active-segment.js";
import { bandFor, placedBy } from "../themes/decor.js";

const PICKER_PREV = "←";
const PICKER_NEXT = "→";

// [LAW:single-enforcer] One display-width measure — rich-js's cellLength, the
// same algebra FlexStrip wraps by — so pagination fits the line the strip
// produces. No second width function.
export function cellWidth(text: string): number {
  return new RichText(text).cellLength;
}

// [LAW:single-enforcer] The width one option row may fill: the render's width
// less what the row's own segment spends around it. The width is the raw
// usable width the strip wraps to (`.term.cols` in a template); the row is
// itself a styled strip segment, so the joiner brackets it with caps
// (powerline's lead and tail, capsule's two caps) that FlexStrip counts inside
// that width, and the segment layout pads every line it emits by the render's
// intra-cell padding on both sides. A row packed to the full width is pushed
// past it by both — the maximally-packed middle pages once overflowed and the
// terminal ate the trailing →. Reserved HERE, at the row-fitting seam, rather
// than by shrinking the width every template reads; stripChromeCols measures
// the per-shape geometry. Every row-laying picker fits a row by this one
// budget.
export function rowBudget(runtime: ActionRuntime): number {
  const { width, chromeCols, padding } = renderBinding(runtime, "a row fit");
  return Math.max(1, width - chromeCols - 2 * padding);
}

// [LAW:single-enforcer] The width a row may fill when it sits in an open
// disclosure body: the row budget less the ✕ that body leads every row with
// (render/disclosure-close.ts), which the walk lays as a cell of its own — its
// glyph, the padding every cell wears, and the seam the joiner lays before the
// next cell. Reserved whether or not the row really sits in a body, so a bare
// row fits the same width a body's would; the template cannot see where it is.
export function ledRowBudget(runtime: ActionRuntime): number {
  const { padding, seamCols } = renderBinding(runtime, "a row fit");
  return Math.max(
    1,
    rowBudget(runtime) -
      (cellWidth(DISCLOSURE_GLYPH_CLOSE) + 2 * padding + seamCols),
  );
}

// [LAW:dataflow-not-control-flow] A pure function of (item widths, available
// width, reserved width): greedy fill into pages, each reserving room for the
// ←/→/✕ affordances. The `page` value selects the slice; an oversized lone item
// gets its own page, which its row divides. Infinite width = one page (the wrap
// case — everything in one cell, which its row divides). Exported for unit testing.
export function paginate(
  widths: readonly number[],
  available: number,
  reserve: number,
): number[][] {
  if (!Number.isFinite(available)) {
    return widths.length > 0 ? [widths.map((_, i) => i)] : [];
  }
  const usable = Math.max(1, available - reserve);
  const pages: number[][] = [];
  let cur: number[] = [];
  let curW = 0;
  for (let i = 0; i < widths.length; i++) {
    const w = widths[i]!;
    if (cur.length === 0) {
      cur = [i];
      curW = w;
    } else if (curW + 1 + w <= usable) {
      cur.push(i);
      curW += 1 + w;
    } else {
      pages.push(cur);
      cur = [i];
      curW = w;
    }
  }
  if (cur.length > 0) pages.push(cur);
  return pages;
}

// ←/→ appear only on a multi-page grid. Reserve arrow space only after a first
// pass proves it overflows — reserving it unconditionally is self-fulfilling (a
// run that fits could be forced to split, making arrows appear unnecessarily).
// The room of the cells before the page — a ✕ the picker draws, the caller's
// lead — is the caller's to reserve. At an
// infinite width (the wrap case) paginate yields one page, so neither pass
// splits.
function gridPages(
  widths: readonly number[],
  available: number,
  navReserve: number,
): readonly LibraryPageLayout[] {
  const arrowReserve = cellWidth(PICKER_PREV) + 1 + cellWidth(PICKER_NEXT) + 1;
  const firstPass = paginate(widths, available, navReserve);
  return (
    firstPass.length > 1
      ? paginate(widths, available, navReserve + arrowReserve)
      : firstPass
  ).map((cells) => [{ label: "", indices: cells }]);
}

// [LAW:dataflow-not-control-flow] Join link-bearing spans with single-space
// separators into ONE RichText (a picker is one `{{ picker }}` expression, so it
// must emit one value; the option/affordance cells ride as spans on it).
export function assemble(frags: readonly RichText[]): RichText {
  const spaced: RichText[] = [];
  for (const frag of frags) {
    if (spaced.length > 0) spaced.push(new RichText(" "));
    spaced.push(frag);
  }
  const assembled = RichText.fromFragments(spaced);
  return assembled.withFormat({ overflow: "ignore", end: "" });
}

// [LAW:types-are-the-program] The page cursor a picker paginates by: the
// SessionState `key` its ←/→/✕ clicks write and the `stateVar` that reads the
// live page back. The standalone `{{ picker }}` resolves it from its named
// set-int page action; a `{{ menu }}` derives it from the menu's identity
// (menuPageKey) — one value shape, two provenances, one renderer.
export interface PickerPage {
  readonly key: string;
  readonly stateVar: string;
}

// [LAW:dataflow-not-control-flow] What a "close" WRITES, as data — the (key,
// value) pairs folded into one atomic set-state by both the ✕ affordance and a
// closeOnPick option click. The standalone picker closes by paging to -1 (the
// when-gate idiom); a menu closes by writing its disclosure key back to the
// closed sentinel and resetting its page cursor. The picker itself never
// branches on which world it is in — the writes flow in.
export type CloseWrites = ReadonlyArray<readonly [key: string, value: string]>;

// [LAW:types-are-the-program] Who closes a picker. `own`: it draws its ✕,
// which performs `writes`, and `onPick` folds the same writes into every
// option click. `led`: it is a row of a disclosure body, which the body leads
// with ITS ✕ — so the picker draws none, pages at the led row's width, and has
// no close of its own to fold into a pick (closeOnPick there is unrepresentable).
export type PickerClose =
  | {
      readonly kind: "own";
      readonly writes: CloseWrites;
      readonly onPick: boolean;
    }
  | { readonly kind: "led" };

// [LAW:types-are-the-program] A cell laid before the page — a `{{ swatches }}`
// row's ◀ ? ▶ — that steps through the options and turns the picker to the
// page holding the one it lands on, so the row follows the value it moved. The
// click resolves both, from the value the key holds when it lands, with the
// page layout this render drew (a PageMap): the page is written as itself, no
// sentinel a page cursor's other readers (a standalone picker's `when`, which
// reads below zero as closed) could take for something else.
export interface PickerStep {
  readonly glyph: string;
  // The step's effects, given the page cursor and layout it turns with
  // (`pageKey, pageLayout`): the caller holds the ring action it steps.
  // `undefined` when the ring offers nowhere to go but the member in force:
  // the glyph is drawn without a link, since one would write the value over
  // itself and say nothing.
  readonly effects:
    | ((turn: readonly string[]) => readonly DrawnEffect[])
    | undefined;
}

// [LAW:no-defensive-null-guards] The loader proves both picker arg names resolve
// to declared actions; this asserts the KIND each must be (apply ⇒ set-option,
// page ⇒ set-int) — a wrong kind is an author error surfaced loudly at render
// (the bar's diagnostics show it), not a silent empty picker.
export function requireKind<K extends CompiledActionDecl["kind"]>(
  runtime: ActionRuntime,
  name: string,
  kind: K,
  shape: string,
  helper: OptionHelper,
): Extract<CompiledActionDecl, { kind: K }> {
  const action = runtime.compiled.get(name);
  if (!action || action.kind !== kind) {
    throw new Error(
      `${helper} references action "${name}" which must be ${shape}, got ${action ? `a ${action.kind} action` : "no such action"}`,
    );
  }
  return action as Extract<CompiledActionDecl, { kind: K }>;
}

// The template functions that bind an option action, each named in the errors
// its own call raises.
export type OptionHelper =
  | "picker"
  | "menu"
  | "carousel"
  | "swatch"
  | "swatches"
  | "themePreview"
  | "memberChecks";

export type OptionAction = Extract<
  CompiledActionDecl,
  { kind: "set-option" | "persist-option" | "layout-op-option" }
>;

// [LAW:one-source-of-truth] The apply action a picker grid binds to is one of
// THREE option-domain-driven kinds (src/render/action.ts): set-option/
// persist-option (a picked value is WRITTEN VERBATIM — set-option's two
// durability twins, differing only in wire verb VERB_SET_CONFIG vs
// VERB_SET_STATE) or layout-op-option (a picked value is ENCODED into a
// structural LayoutOp before writing — brandon-layout-edit-2gc.3's
// `insertSegmentFrom`). All three share the same option-domain gate
// (deriveActionValidators/deriveConfigActionValidators) and the same "pick a
// cell, apply it" shape; only WHAT the click writes differs, which is
// realize()'s job, not the picker's. Rejecting any of the three here would be
// an artificial gap — there is nothing about "picker" that excludes one kind.
//
// [LAW:single-enforcer] Exported so the one thing a caller needs BEFORE the grid
// renders — the option domain's own painter, for `optionPaint` — is read
// through the same resolution renderPicker itself makes, a `do`'s head
// included. A second lookup could disagree with the grid about which action
// the options belong to.
export function requireOptionKind(
  runtime: ActionRuntime,
  name: string,
  helper: OptionHelper,
): OptionAction {
  // [LAW:dataflow-not-control-flow] A `do` resolves to its head BEFORE the
  // kind check, so a picker over a `do` headed by an option action is a picker
  // over that option kind — the grid, its current-mark, and its close folding
  // are the code they already were.
  const declared = runtime.compiled.get(name);
  const action = declared ? presentedAction(declared) : declared;
  if (
    !action ||
    (action.kind !== "set-option" &&
      action.kind !== "persist-option" &&
      action.kind !== "layout-op-option")
  ) {
    throw new Error(
      `${helper} references action "${name}" which must be a set-option, persist-option, or layout-op-option action ({ set, from }, { persist, from }, or { persist, insertSegmentFrom, anchor, relation }), got ${action ? `a ${action.kind} action` : "no such action"}`,
    );
  }
  return action;
}

// [LAW:dataflow-not-control-flow] The page value (and the live width) select
// which option cells render and which boundary arrows exist — a boundary arrow is
// an ABSENT fragment, never a skipped branch. ←/→ navigate the page key
// (render-computed p±1); ✕ performs the caller-supplied close writes; each
// option click APPLIES its option AND (when closeOnPick) folds the same close
// writes into one atomic set-state — the caller owns what closing means, so the
// author never re-states a key.
// [LAW:single-enforcer] Exported so the `{{ menu }}` helper renders its body
// through the SAME picker renderer — a menu body IS a picker grid; there is no
// second grid implementation to drift. The menu adds only the disclosure
// wrapper, never a parallel picker.
export function renderPicker(
  applyName: string,
  // [LAW:parse-dont-validate] The caller's own `requireOptionKind` of
  // `applyName`, under its own helper's name: each caller needs the action
  // before the grid (its painter), so the grid takes the checked one rather
  // than asking again under a name the template never called.
  apply: OptionAction,
  page: PickerPage,
  close: PickerClose,
  paged: boolean,
  runtime: ActionRuntime,
  itemPaint: ItemPaint,
  // The ✕'s text on the ground the picker is laid on (`closeOn`): the caller
  // knows that ground — a menu body's plane, a bare picker's own segment.
  closeStyle: Style,
  // Steps the caller lays before the page, after any ✕ — a `{{ swatches }}`
  // row's ◀ ? ▶. The page is fitted to what they leave of the row.
  steps: readonly PickerStep[] = [],
): readonly RichText[] {
  // [LAW:one-source-of-truth] The GRID reads the presented action above (its
  // options, its current-mark); the CLICK is realized from the declaration
  // itself, through the same fold `{{ action }}` uses. That is what carries a
  // `do`'s followers into a picked option — the picker never learns what a
  // `do` is, and there is no second projection of "what does this option
  // write" to drift from realize's.
  const declared = runtime.compiled.get(applyName)!;
  const binding = renderBinding(runtime, "picker");
  const { store } = binding;
  const sessionId = clickSession(runtime, "picker");
  // [LAW:no-defensive-null-guards] layout-op-option carries no `stateVar` —
  // a structural insert is a one-shot trigger, not a persisted single value,
  // so there is no "current selection" to mark. `undefined` here (never a
  // magic sentinel string) makes every option's `option === current` compare
  // false below, structurally rather than by accident.
  const current =
    "stateVar" in apply ? readVar(store, apply.stateVar) : undefined;

  // [LAW:dataflow-not-control-flow] An item is placed by its index in the
  // WHOLE option domain, not on its page: paging changes which cells show,
  // never how an option is drawn. The grid pages by the drawn cells' widths,
  // so a cell carrying a swatch fits the row it is laid in.
  const optionFace = (i: number, label: string): RichText => {
    const option = apply.options[i]!;
    return itemPaint(
      { index: i, count: apply.options.length },
      option,
      label,
      option === current,
    );
  };

  // In wrap mode (available = Infinity) everything stands on one page. A led
  // picker pages at the led row's width, and reserves no ✕ it does not draw.
  const available = !paged
    ? Infinity
    : close.kind === "led"
      ? ledRowBudget(runtime)
      : rowBudget(runtime);
  const navReserve =
    (close.kind === "led" ? 0 : cellWidth(DISCLOSURE_GLYPH_CLOSE) + 1) +
    steps.reduce((cols, step) => cols + cellWidth(step.glyph) + 1, 0);

  // [LAW:dataflow-not-control-flow] A page is the sections it shows; a plain
  // domain's one section is the run of cells `paginate` fits to the width, and
  // a catalogue domain's (`library`, src/config/option-domain.ts) are its
  // groups. The cursor, the ←/→/✕ affordances and the click are the same code
  // either way — only what a page is made of differs, and that is data. The
  // catalogue's entries are taken once, here, and read by layout and rows.
  const catalogue = apply.library && {
    groups: apply.library.groups,
    entries: apply.options.map(apply.library.entry),
  };
  const labelOf = apply.labelOf ?? ((option: string) => option);
  // A grid's cells are drawn once: measured to page them, then laid.
  const gridFaces =
    catalogue === undefined
      ? apply.options.map((option, i) => optionFace(i, labelOf(option)))
      : [];
  const pages: readonly LibraryPageLayout[] =
    catalogue !== undefined
      ? libraryLayout(catalogue.entries, catalogue.groups, paged)
      : gridPages(
          gridFaces.map((face) => face.cellLength),
          available,
          navReserve,
        );

  // [LAW:no-defensive-null-guards] The page value genuinely may be absent/empty
  // (the key was never written) — parse it at this trust boundary; an unset
  // value is the first page and one past the end the last, so the picker never
  // indexes a non-existent page. A value below zero is the page holding the
  // option in force (PAGE_HOLDING_CURRENT): a list opens where its value is.
  // (A standalone picker's `when` hides it at page < 0, so it never draws
  // one — which is why a step writes the page it lands on, never that.)
  // [LAW:one-source-of-truth] The layout the draw shows is the layout its
  // links carry, so a page arrow and a swatches step turn by the pages drawn.
  const pageMap = pageMapOf(pages, apply.options.length);
  // What a page arrow's click cannot read when a rule chooses the key.
  const centre =
    "stateVar" in apply
      ? ruledName(renderBinding(runtime, "picker"), apply)
      : "";
  const spelledPageMap = spellPageMap(pageMap);
  const pageIdx = pageShown(
    readVar(store, page.stateVar),
    pageHolding(
      pageMap,
      current === undefined ? -1 : apply.options.indexOf(current),
    ),
    pages.length,
  );
  const pageSections = pages[pageIdx] ?? [];

  // [LAW:one-source-of-truth] An arrow carries its direction, never the page
  // this draw would turn to: the click turns from the page the cursor shows
  // when it lands (turn-page, src/renderer/verbs/index.ts).
  const pageTurn = (by: number): DrawnAction =>
    actionTarget([
      {
        verb: VERB_TURN_PAGE,
        args: [
          sessionId,
          applyName,
          page.key,
          String(by),
          spelledPageMap,
          centre,
        ],
      },
    ]);
  // [LAW:dataflow-not-control-flow] The close writes arrive as data (see
  // CloseWrites); ✕ performs exactly them, and a closeOnPick option click folds
  // the same pairs into its apply write — one atomic set-state either way, so
  // "what closing means" cannot diverge between the two affordances.
  const closeWrite: readonly DrawnEffect[] =
    close.kind === "led"
      ? []
      : [
          {
            verb: VERB_SET_STATE,
            args: [sessionId, ...close.writes.flatMap(([k, v]) => [k, v])],
          },
        ];
  // [LAW:single-enforcer] A closeOnPick option click is the pick's own effects
  // followed by the close writes — concatenated, nothing more. The daemon's
  // dispatch joins adjacent session writes into one atomic batch, so a session
  // pick and its close land together, and a durable pick (set-config, a layout
  // op) keeps its own verb and its place before the close.
  // This is the same concatenation a `do` action's members get: one rule for
  // "several writes, one click", not one per producer.
  const closeEffects = close.kind === "own" && close.onPick ? closeWrite : [];
  // [LAW:single-enforcer] Each drawn member's click, realized once: its link,
  // or why the session cannot pick it. A member withheld is still drawn,
  // without a link. Only the page's members are drawn, so only they are
  // realized.
  const picks: Realized[] = [];
  const pickOf = (i: number): Realized =>
    (picks[i] ??= realize(
      declared,
      apply.options[i]!,
      apply.options[i],
      binding,
      sessionId,
    ));
  const whyNot = (i: number): string => whyNotOffered(pickOf(i));
  const optionCell = (face: RichText, i: number): RichText =>
    linkOver(
      face,
      linkWhereOffered(pickOf(i), (effects) => {
        if (
          applyName === controlApply("renderer") &&
          apply.options[i] === "juiced"
        ) {
          const pid = readVar(store, RELAUNCH_PID_VAR);
          if (/^[1-9]\d*$/.test(pid))
            return {
              kind: "attach-renderer" as const,
              session: sessionId,
              pid,
            };
        }
        return actionTarget([...effects, ...closeEffects]);
      }),
    );
  // [LAW:dataflow-not-control-flow] A led picker is closed by the body's ✕.
  const nav: RichText[] =
    close.kind === "led"
      ? []
      : [
          linkFragment(
            DISCLOSURE_GLYPH_CLOSE,
            actionTarget(closeWrite),
            false,
            closeStyle,
          ),
        ];
  // A step lands on an option and turns to the page holding it — one click,
  // one batch of session writes.
  nav.push(
    ...steps.map(({ glyph, effects }) =>
      linkFragment(
        glyph,
        effects && actionTarget(effects([page.key, spelledPageMap])),
        false,
      ),
    ),
  );
  if (pageIdx > 0) {
    nav.push(linkFragment(PICKER_PREV, pageTurn(-1), false));
  }
  const next =
    pageIdx < pages.length - 1
      ? [linkFragment(PICKER_NEXT, pageTurn(1), false)]
      : [];

  if (catalogue === undefined) {
    const indices = pageSections.flatMap((section) => section.indices);
    return [
      assemble([
        ...nav,
        ...indices.map((i) => optionCell(gridFaces[i]!, i)),
        ...next,
      ]),
    ];
  }

  // A library page: the nav row names where the reader is — the page's group
  // whenever it holds one, and its place when there are several pages — then
  // one row per member, name and description, each row the member's whole
  // click target.
  const bold = new Style({ bold: true });
  const position = pages.length > 1 ? ` ${pageIdx + 1}/${pages.length}` : "";
  const where =
    pageSections.length === 1
      ? [new RichText(`${pageSections[0]!.label}${position}`, { style: bold })]
      : [];
  const lines: RichText[] = [assemble([...nav, ...where, ...next])];
  for (const section of pageSections) {
    if (pageSections.length > 1) {
      lines.push(assemble([new RichText(section.label, { style: bold })]));
    }
    const nameWidth = Math.max(
      ...section.indices.map((i) => cellWidth(labelOf(apply.options[i]!))),
    );
    for (const i of section.indices) {
      const name = labelOf(apply.options[i]!);
      const entry = catalogue.entries[i]!;
      // [LAW:dataflow-not-control-flow] A member the session cannot pick says
      // what it needs where its description goes.
      const why = whyNot(i);
      // An authored description is free text and a row is one cell: control
      // characters and line breaks fold to single spaces, as a diagnostic's do.
      const authored = why === "" ? entry.description : why;
      const description =
        authored === undefined ? undefined : sanitizeText(authored);
      const gap = " ".repeat(nameWidth - cellWidth(name) + 2);
      const row =
        description === undefined ? name : `${name}${gap}${description}`;
      const face = optionFace(i, fitCells(row, available));
      lines.push(assemble([optionCell(face, i)]));
    }
  }
  return lines;
}

// [LAW:dataflow-not-control-flow] One func; the two action NAMES select which
// declared effects fire, the two bools are the bounded author choices
// (closeOnPick, paged). Returns T (RichText), the single fragment go-template-js
// emits for `{{ picker … }}`.
//
// [LAW:no-mode-explosion] The bools are OPTIONAL trailing values with a
// documented default of `false`: `closeOnPick=false` is stay-open (a pick
// recolors live and LEAVES THE MENU OPEN so themes can be tried in a row — the
// baseline UX; the ✕ affordance closes), `closeOnPick=true` is the opt-in where a
// pick ALSO writes the page key closed; `paged=false` is one wrapping page,
// `paged=true` slices into ←/→ pages at the live width. Go spells an optional
// tail as a variadic parameter, so the gate requires the two action names and
// types every bool after them, an omitted bool arrives `undefined` and resolves
// to the default here, and the body refuses a fourth. Authoring stay-open +
// paged is `{{ picker "a" "p" false true }}`. `inBody=true` is a picker that
// is a row of a disclosure body: the body's ✕ closes it, so it draws no ✕ of
// its own (its ✕ would page to -1, which hides nothing there).
//
// [LAW:one-way-deps] The caller injects this FuncMap into createCcCandybarEngine
// (capabilities-over-context) so the generic engine never imports the picker.
export function pickerFuncs(
  runtime: ActionRuntime,
  activeSegment: ActiveSegmentRef,
): FuncMap {
  return {
    // [LAW:carrying-cost] A placement compiles one range. The action supplies
    // the choices; their check marks depend only on the current draw.
    memberChecks: {
      fn: (name: string, held: string, parent: string) => {
        const { domain } = requireKind(
          runtime,
          name,
          "toggle-member",
          "a toggleMember action",
          "memberChecks",
        );
        const following = domain.inherit?.value === held;
        const worn = following ? parent : held;
        const selection = domain.parseSelection(worn);
        if (selection === null)
          throw new Error(
            `memberChecks "${name}": invalid selection "${worn}"`,
          );
        const members = domain.membersOf(selection);
        // [LAW:one-source-of-truth] One checkbox spelling across this menu: a
        // box, then what it checks.
        const label = (value: string, mark: string) => `${mark} ${value}`;
        const box = (checked: boolean) => (checked ? "☑" : "☐");
        // [LAW:nothing-unseen] A selection paints in its written order, so each
        // checked member shows its place in that order: the menu shows the
        // value it edits, not only which members it holds.
        return {
          empty: label(domain.empty, box(held === domain.empty)),
          follow: domain.inherit && label(domain.inherit.value, box(following)),
          members: domain.members.map((name) => {
            const place = members.indexOf(name);
            return {
              name,
              label: label(
                name,
                place < 0 ? box(false) : `${box(true)} ${place + 1}`,
              ),
            };
          }),
        };
      },
      argTypes: ["string", "string", "string"],
      arity: { kind: "exact" },
    },
    picker: {
      fn: (
        applyName: string,
        pageName: string,
        closeOnPick?: boolean,
        paged?: boolean,
        inBody?: boolean,
        ...extra: boolean[]
      ) => {
        refuseSurplus(
          `picker "${applyName}"`,
          ["closeOnPick", "paged", "inBody"],
          extra,
        );
        // [LAW:one-source-of-truth] The standalone picker's page cursor comes
        // from its NAMED set-int action (the documented desugaring surface);
        // closing means paging to -1, the when-gate idiom its host row reads
        // (`{{ ge (int .page) 0 }}`).
        const page = requireKind(
          runtime,
          pageName,
          "set-int",
          "an int action ({ set, int: true })",
          "picker",
        );
        // [LAW:no-silent-failure] A body's ✕ closes a led picker, and the
        // picker cannot know what that ✕ writes, so it has no close to fold
        // into a pick.
        if (inBody === true && closeOnPick === true) {
          throw new Error(
            `{{ picker "${applyName}" … }} sets both closeOnPick and inBody; a picker in a body is closed by the body's ✕, so it has no close to fold into a pick`,
          );
        }
        const apply = requireOptionKind(runtime, applyName, "picker");
        const active = requireActiveSegment(activeSegment, "{{ picker }}");
        if (active.bg === undefined) {
          throw new Error(
            `{{ picker }} is not available while segments.${active.placement.segment}'s own "bg:" is being evaluated — a picker is drawn on that background`,
          );
        }
        // [LAW:types-are-the-program] `{{ picker }}` emits one value, so a
        // catalogue's rows past its first drop below the segment on its
        // declared drop list, the channel a `{{ menu }}` body rides — one
        // library layout, wherever it is drawn.
        const drawnAt = activeSegment.drawnAt();
        const draw = (ground: ColorRgba): readonly RichText[] =>
          renderPicker(
            applyName,
            apply,
            { key: page.key, stateVar: page.stateVar },
            inBody === true
              ? { kind: "led" }
              : {
                  kind: "own",
                  writes: [[page.key, PAGE_HOLDING_CURRENT]],
                  onPick: closeOnPick === true,
                },
            paged === true,
            runtime,
            // A bare `{{ picker }}` authors no options dict, so it places by
            // the default — the same resolution a `{{ menu }}` with no
            // "distribution" option makes.
            optionPaint(
              active,
              placedBy(undefined),
              renderLook(runtime, "{{ picker }}"),
              apply.paletteOf,
              drawnAt,
              ground,
            ),
            closeOn(active.palette, ground, drawnAt),
          );
        // [LAW:one-source-of-truth] A catalogue's drops open the segment's
        // band, so the walk draws its first row on the band's state and the
        // drops on its plane (node-registry's `trigger` and `band`); each is
        // painted on the ground it is drawn on, read from the same band.
        const band = bandFor(active.palette, active.disclosure, drawnAt);
        // A catalogue page laid out as one line drops nothing, so its segment
        // stays closed and the line is drawn on the segment's own ground.
        const [, ...rows] = apply.library === undefined ? [] : draw(band.plane);
        if (rows.length === 0) return draw(active.bg)[0]!;
        active.drops.push(...rows.map((row) => ({ key: page.key, body: row })));
        return draw(band.state)[0]!;
      },
      argTypes: ["string", "string", "bool"],
      arity: { kind: "variadic" },
      returnType: "T",
    },
  };
}
