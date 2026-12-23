// [LAW:one-source-of-truth] Which one conversation may carry the WebKit bar,
// and the cells of its own statusline rows, or why none may. Every panel is
// configured from this one answer, so no panel lies over rows another
// conversation printed or takes a click meant for another.

import {
  compareStructural,
  computed,
  observable,
  reaction,
  runInAction,
} from "mobx";

import type { KeyboardFocus } from "../bar-window/availability.js";
import { hiddenBecause, type LayoutResult } from "../bar-window/layout.js";
import type { PanelLayout } from "../bar-window/panel-protocol.js";
import type { PrintedRows } from "../render/printed-statusline.js";
import type { TmuxHint } from "../tmux-hint.js";
import type { DaemonLogger } from "../utils/logger.js";
import type { InstanceView } from "./claude-instances.js";
import type { SessionId } from "./foundations/session-id.js";
import type { ReadTicket } from "./pane-visibility.js";
import type { Owner } from "./statusline-takes.js";

// What one WebKit session's follower found in its pane at its last placement.
export interface Placed {
  readonly pane: TmuxHint;
  // Where its panel would sit, or why it cannot, before the selection.
  readonly result: LayoutResult;
  // The statusline rows marked in the pane, or null for none whole.
  readonly printed: PrintedRows | null;
  // Whether tmux gives this pane its window's keys.
  readonly paneActive: boolean;
  // Where the terminal showing the pane has its keyboard focus.
  readonly keyboard: KeyboardFocus;
}

type InsetLayout = PanelLayout & { readonly placement: "inset" };

// [LAW:types-are-the-program] Why no conversation carries the bar.
export type NoneWhy =
  | "conversation-unknown"
  | "no-webkit-window"
  | "rows-hidden"
  | "rows-not-own"
  | "ownership-stale"
  | "rows-unconfirmed"
  | "evidence-conflicts"
  | "no-evidence";

export type Selection =
  | {
      readonly kind: "selected";
      readonly session: SessionId;
      readonly pid: number;
      readonly layout: InsetLayout;
      // Whose word put focus there: Claude's own report, or macOS showing
      // the keyboard in the pane's terminal.
      readonly by: "claude" | "macos";
    }
  | { readonly kind: "none"; readonly why: NoneWhy }
  | {
      readonly kind: "failed";
      readonly session: SessionId;
      readonly issue: string;
    };

export interface SelectionInputs {
  // The instance Claude reports focused, if any (ClaudeInstances.focused).
  readonly focused: {
    readonly pid: number;
    readonly conversation: SessionId | null;
  } | null;
  readonly instance: (pid: number) => InstanceView;
  readonly placed: ReadonlyMap<SessionId, Placed>;
  readonly owner: (pane: TmuxHint) => Owner | undefined;
  readonly showing: (pid: number) => SessionId | undefined;
  readonly heardSince: (socket: string, ticket: ReadTicket) => boolean;
}

// What a panel says when its rows are fine but another answer holds the bar.
const NOT_SELECTED: Readonly<Record<NoneWhy | "other", string>> = {
  "conversation-unknown": "Claude is between conversations",
  "no-webkit-window": "The focused conversation does not use WebKit",
  "rows-hidden": "The focused conversation's statusline is not on screen",
  "rows-not-own": "The rows in the pane are another conversation's",
  "ownership-stale":
    "The conversation has changed since its statusline was printed",
  "rows-unconfirmed": "The statusline rows have not been read since printing",
  "evidence-conflicts": "More than one terminal shows keyboard focus",
  "no-evidence": "Keyboard focus is not in a Claude conversation",
  other: "Another conversation has the bar",
};

// [LAW:single-enforcer] Whose rows a pane shows: the conversation whose
// answer the pane's process last took, still the one it draws for, with a
// read made after the take finding exactly that answer's rows.
function ownership(
  session: SessionId,
  placed: Placed,
  inputs: SelectionInputs,
): { readonly pid: number } | NoneWhy {
  const owner = inputs.owner(placed.pane);
  if (owner?.take.session !== session) return "rows-not-own";
  if (inputs.showing(owner.pid) !== session) return "ownership-stale";
  const rows = placed.printed;
  return inputs.heardSince(placed.pane.socket, owner.take.heard) &&
    rows?.via === "poll" &&
    rows.rows === owner.take.rows
    ? { pid: owner.pid }
    : "rows-unconfirmed";
}

const isInset = (layout: PanelLayout): layout is InsetLayout =>
  layout.placement === "inset";

const insetOf = ({ result: { layout } }: Placed): InsetLayout | undefined =>
  isInset(layout) ? layout : undefined;

// Claude's report names the conversation; the rows must be its own and its
// process the one Claude names.
function byClaude(
  focused: { readonly pid: number; readonly conversation: SessionId | null },
  inputs: SelectionInputs,
): Selection {
  const session = focused.conversation;
  if (session === null) return { kind: "none", why: "conversation-unknown" };
  const placed = inputs.placed.get(session);
  if (placed === undefined) return { kind: "none", why: "no-webkit-window" };
  if (placed.result.issue)
    return { kind: "failed", session, issue: placed.result.issue };
  const layout = insetOf(placed);
  if (layout === undefined) return { kind: "none", why: "rows-hidden" };
  const owned = ownership(session, placed, inputs);
  if (typeof owned === "string") return { kind: "none", why: owned };
  return owned.pid === focused.pid
    ? { kind: "selected", session, pid: owned.pid, layout, by: "claude" }
    : { kind: "none", why: "rows-not-own" };
}

// With no report from Claude, macOS must show the keyboard in exactly one
// conversation's own rows. An instance that has spoken for itself is never
// overruled: one blurred, or showing another conversation, is no candidate.
function byMacos(inputs: SelectionInputs): Selection {
  const found: Array<Extract<Selection, { kind: "selected" }>> = [];
  for (const [session, placed] of inputs.placed) {
    const layout = insetOf(placed);
    if (!layout || !placed.paneActive || placed.keyboard !== "focused")
      continue;
    const owned = ownership(session, placed, inputs);
    if (typeof owned === "string") continue;
    const said = inputs.instance(owned.pid);
    const silent =
      said.kind === "unheard" ||
      (said.kind === "present" &&
        said.focus === "unknown" &&
        said.conversation === session);
    if (silent)
      found.push({
        kind: "selected",
        session,
        pid: owned.pid,
        layout,
        by: "macos",
      });
  }
  if (found.length > 1) return { kind: "none", why: "evidence-conflicts" };
  return found[0] ?? { kind: "none", why: "no-evidence" };
}

// [LAW:effects-at-boundaries] The answer, from the facts alone.
export const decide = (inputs: SelectionInputs): Selection =>
  inputs.focused ? byClaude(inputs.focused, inputs) : byMacos(inputs);

// [LAW:one-source-of-truth] A session's panel: the selection's inset, or
// hidden with the reason its own placement gives, or else why the bar is not
// there.
export function panelLayout(
  session: SessionId,
  placed: Placed,
  selection: Selection,
): PanelLayout {
  if (selection.kind === "selected" && selection.session === session)
    return selection.layout;
  if (placed.result.layout.placement === "hidden") return placed.result.layout;
  return hiddenBecause(
    NOT_SELECTED[selection.kind === "none" ? selection.why : "other"],
  );
}

const described = (selection: Selection): string =>
  selection.kind === "selected"
    ? `selected sid=${JSON.stringify(selection.session)} pid=${selection.pid} by=${selection.by} cells=${selection.layout.column},${selection.layout.row} ${selection.layout.width}x${selection.layout.height}`
    : selection.kind === "none"
      ? `none why=${selection.why}`
      : `failed sid=${JSON.stringify(selection.session)} issue=${JSON.stringify(selection.issue)}`;

// The facts the selection reads beside the placements it is told of.
export type SelectionFacts = Omit<SelectionInputs, "placed">;

export class BarSelection {
  // [LAW:one-way-deps] Followers report where each session's rows are, and
  // read the answer back, so the answer is built before any follower.
  private readonly placed = observable.map<SessionId, Placed>(
    {},
    { deep: false },
  );
  // [LAW:no-ambient-temporal-coupling] Every input is observable, so any
  // change in focus, takes, reads or placements re-decides at once, and an
  // answer equal to the last one wakes nobody.
  private readonly answer;
  private readonly stopLogging: () => void;

  constructor(facts: () => SelectionFacts, log: DaemonLogger) {
    this.answer = computed(() => decide({ ...facts(), placed: this.placed }), {
      equals: compareStructural,
    });
    // [LAW:nothing-unseen] Each change of the answer, with what it was.
    this.stopLogging = reaction(
      () => this.answer.get(),
      (now, was) =>
        log("info", `bar selection ${described(now)} was=${was?.kind ?? "-"}`),
      { fireImmediately: true },
    );
  }

  // A placement equal to the last one changes no fact.
  place(session: SessionId, placed: Placed): void {
    if (compareStructural(this.placed.get(session), placed)) return;
    runInAction(() => this.placed.set(session, placed));
  }

  forget(session: SessionId): void {
    runInAction(() => this.placed.delete(session));
  }

  current(): Selection {
    return this.answer.get();
  }

  close(): void {
    this.stopLogging();
  }
}
