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

import type { KeyboardAt } from "../bar-window/availability.js";
import {
  hiddenBecause,
  layoutOf,
  type InsetLayout,
  type Placement,
} from "../bar-window/layout.js";
import type { PanelLayout } from "../bar-window/panel-protocol.js";
import type { PrintedRows } from "../render/printed-statusline.js";
import type { DaemonLogger } from "../utils/logger.js";
import type { InstanceView } from "./claude-instances.js";
import type { SessionId } from "./foundations/session-id.js";
import { clientsOfServer, type ClientPanes } from "./pane-visibility.js";
import { siteKey, type HeldSite } from "./print-sites.js";
import type { Take } from "./statusline-takes.js";

// What one WebKit session's follower found at its print site at its last
// placement.
export interface Placed {
  readonly site: HeldSite;
  // Where its panel would sit, or why it cannot, before the selection.
  readonly placement: Placement;
  // The statusline rows marked at the site, or null for none whole.
  readonly printed: PrintedRows | null;
}

// [LAW:types-are-the-program] Why no conversation carries the bar.
export type NoneWhy =
  | "conversation-unknown"
  | "no-webkit-window"
  | "placing"
  | "rows-hidden"
  | "rows-unrecorded"
  | "rows-not-own"
  | "rows-unattributed"
  | "rows-other-process"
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
      // the keyboard in the terminal showing the site.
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
  // Where macOS shows the keyboard, among the clients of the sites below.
  readonly keyboard: KeyboardAt;
  // The sites the WebKit sessions print at.
  readonly sites: () => readonly HeldSite[];
  // The pane each client of a tmux server types into.
  readonly clientPanes: (socket: string) => ClientPanes | null;
  // Whether a session's window demand has a site to follow.
  readonly follows: (session: SessionId) => boolean;
  readonly placed: ReadonlyMap<SessionId, Placed>;
  // The answer last taken at a site: who printed its rows.
  readonly taken: (site: HeldSite) => Take | undefined;
  // The conversation a process last asked a statusline for.
  readonly requested: (pid: number) => SessionId | undefined;
}

// What a panel whose own rows are fine says when no conversation has the bar.
const NONE_SAYS: Readonly<Record<NoneWhy, string>> = {
  "conversation-unknown": "Claude is between conversations",
  "no-webkit-window": "The focused conversation does not use WebKit",
  placing: "The bar is moving to the focused conversation",
  "rows-hidden": "The focused conversation's statusline is not on screen",
  "rows-unrecorded": "No answer taken where the rows print has been heard",
  "rows-not-own": "The rows shown are another conversation's",
  "rows-unattributed": "The rows shown were printed by an unnamed process",
  "rows-other-process": "The rows shown were printed by another Claude process",
  "ownership-stale":
    "The conversation has changed since its statusline was printed",
  "rows-unconfirmed": "The statusline rows have not been read since printing",
  "evidence-conflicts": "The keyboard is in more than one conversation's rows",
  "no-evidence": "Keyboard focus is not in a Claude conversation",
};

// [LAW:types-are-the-program] Why a panel whose rows are fine is hidden: what
// the answer says instead, for every answer.
const elsewhere = (selection: Selection): string => {
  switch (selection.kind) {
    case "selected":
      return "Another conversation has the bar";
    case "none":
      return NONE_SAYS[selection.why];
    case "failed":
      return "The focused conversation's statusline cannot be placed";
  }
};

// [LAW:single-enforcer] Whose rows a site shows: the conversation whose
// answer was last taken there, by a process that still asks for it, with a
// read made after the take finding exactly that answer's rows.
function ownership(
  session: SessionId,
  placed: Placed,
  inputs: SelectionInputs,
): { readonly pid: number } | NoneWhy {
  const take = inputs.taken(placed.site);
  if (take === undefined) return "rows-unrecorded";
  const { pid, session: printedFor, rows } = take.printed;
  if (printedFor !== session) return "rows-not-own";
  if (pid === null) return "rows-unattributed";
  if (inputs.requested(pid) !== session) return "ownership-stale";
  const marked = placed.printed;
  return take.heard() && marked?.via === "poll" && marked.rows === rows
    ? { pid }
    : "rows-unconfirmed";
}

// [LAW:single-enforcer] The one site macOS shows the keyboard in: a terminal
// site whose own client has it, or the pane a tmux client that has it types
// into. Keyboard focus is one fact about the machine, so at most one site
// holds it, and evidence naming two names none.
function keyboardSite(inputs: CandidateInputs): HeldSite | NoneWhy {
  const { keyboard } = inputs;
  if (keyboard.kind === "none") return "no-evidence";
  const has = (pid: number, tty: string) =>
    keyboard.clients.some((client) => client.pid === pid && client.tty === tty);
  const found = inputs.sites().filter((site) => {
    if (site.kind === "terminal") return has(site.pid, site.tty);
    return clientsOfServer(
      inputs.clientPanes(site.pane.socket),
      site.pane,
    ).some(
      (client) => client.pane === site.pane.pane && has(client.pid, client.tty),
    );
  });
  if (found.length > 1) return "evidence-conflicts";
  return found[0] ?? "no-evidence";
}

// [LAW:types-are-the-program] Who may carry the bar, from evidence that costs
// nothing per session: Claude's own report of the conversation it shows, or
// else the conversation whose answer was last taken at the site macOS shows
// the keyboard in. Only this conversation's rows are then followed.
export type Candidate =
  | {
      readonly kind: "candidate";
      readonly session: SessionId;
      readonly by: "claude";
      // The process Claude says shows the conversation.
      readonly pid: number;
    }
  | {
      readonly kind: "candidate";
      readonly session: SessionId;
      readonly by: "macos";
      // The site the keyboard is in, whose rows must be the session's own.
      readonly site: HeldSite;
    }
  | { readonly kind: "none"; readonly why: NoneWhy };

// The facts the candidate is read from: none of them a placement.
export type CandidateInputs = Omit<SelectionInputs, "placed" | "follows">;

// [LAW:effects-at-boundaries] The candidate, from the facts alone. An instance
// that has spoken for itself is never overruled: one blurred, or showing
// another conversation, is no candidate of the keyboard's.
export function who(inputs: CandidateInputs): Candidate {
  const { focused } = inputs;
  if (focused !== null)
    return focused.conversation === null
      ? { kind: "none", why: "conversation-unknown" }
      : {
          kind: "candidate",
          session: focused.conversation,
          by: "claude",
          pid: focused.pid,
        };
  const site = keyboardSite(inputs);
  if (typeof site === "string") return { kind: "none", why: site };
  const take = inputs.taken(site);
  if (take === undefined) return { kind: "none", why: "rows-unrecorded" };
  const { session, pid } = take.printed;
  const said =
    pid === null ? { kind: "unheard" as const } : inputs.instance(pid);
  const silent =
    said.kind === "unheard" ||
    (said.kind === "present" &&
      said.focus === "unknown" &&
      said.conversation === session);
  return silent
    ? { kind: "candidate", session, by: "macos", site }
    : { kind: "none", why: "no-evidence" };
}

// The candidate's own rows, where its follower placed them, or why the bar
// cannot sit there.
function where(
  candidate: Extract<Candidate, { kind: "candidate" }>,
  inputs: SelectionInputs,
): Selection {
  const { session } = candidate;
  const placed = inputs.placed.get(session);
  if (placed === undefined)
    return {
      kind: "none",
      why: inputs.follows(session) ? "placing" : "no-webkit-window",
    };
  if (
    candidate.by === "macos" &&
    siteKey(placed.site) !== siteKey(candidate.site)
  )
    return { kind: "none", why: "rows-not-own" };
  const { placement } = placed;
  if (placement.kind === "failed")
    return { kind: "failed", session, issue: placement.issue };
  if (placement.kind === "hidden") return { kind: "none", why: "rows-hidden" };
  const owned = ownership(session, placed, inputs);
  if (typeof owned === "string") return { kind: "none", why: owned };
  if (candidate.by === "claude" && owned.pid !== candidate.pid)
    return { kind: "none", why: "rows-other-process" };
  return {
    kind: "selected",
    session,
    pid: owned.pid,
    layout: placement.layout,
    by: candidate.by,
  };
}

// [LAW:effects-at-boundaries] The answer, from the facts alone.
const answerFor = (candidate: Candidate, inputs: SelectionInputs): Selection =>
  candidate.kind === "none" ? candidate : where(candidate, inputs);

export const decide = (inputs: SelectionInputs): Selection =>
  answerFor(who(inputs), inputs);

// [LAW:one-source-of-truth] A session's panel: the selection's inset, or
// hidden with the reason its own placement gives, or else why the bar is not
// there.
export function panelLayout(
  session: SessionId,
  placed: Placed | undefined,
  selection: Selection,
): PanelLayout {
  if (selection.kind === "selected" && selection.session === session)
    return selection.layout;
  if (placed === undefined)
    return hiddenBecause("The host has not placed this statusline yet");
  return placed.placement.kind === "inset"
    ? hiddenBecause(elsewhere(selection))
    : layoutOf(placed.placement);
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
  // [LAW:one-source-of-truth] Where each WebKit session's rows are, as its
  // follower last found them: the one record the answer and every panel's
  // layout are read from.
  private readonly placed = observable.map<SessionId, Placed>(
    {},
    { deep: false },
  );
  // [LAW:no-ambient-temporal-coupling] Every input is observable, so any
  // change in focus, takes, reads or placements re-decides at once, and an
  // answer equal to the last one wakes nobody.
  private readonly answer;
  // [LAW:single-enforcer] The one session the display is bound to: the
  // candidate, when its window demand has a site to follow. Nothing else is
  // followed, attached or measured.
  private readonly binding;
  private readonly stopLogging: () => void;

  constructor(facts: () => SelectionFacts, log: DaemonLogger) {
    // [LAW:one-source-of-truth] One candidate, which both the answer and the
    // binding read, so the session bound is the one the answer is about.
    const known = computed(facts);
    const candidate = computed(() => who(known.get()), {
      equals: compareStructural,
    });
    this.answer = computed(
      () => answerFor(candidate.get(), { ...known.get(), placed: this.placed }),
      { equals: compareStructural },
    );
    this.binding = computed(() => {
      const chosen = candidate.get();
      return chosen.kind === "candidate" && known.get().follows(chosen.session)
        ? chosen.session
        : null;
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

  bound(): SessionId | null {
    return this.binding.get();
  }

  // [LAW:dataflow-not-control-flow] What one session's panel is told, from
  // its placement and the answer, whichever moved.
  layoutFor(session: SessionId): PanelLayout {
    return panelLayout(session, this.placed.get(session), this.answer.get());
  }

  close(): void {
    this.stopLogging();
  }
}
