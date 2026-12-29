// [LAW:single-enforcer] The host's one performer of the acts a renderer's
// turns return: what a click or a renderer choice asks done in the world. Each
// act is performed by its kind's performer, and how it ended is its outcome:
// what it did, or why it did not, said once on its act line and handed back as
// the act's `effect-done`.

import { stat } from "node:fs/promises";
import type { Act, EffectOutcome } from "../renderer-interface/interface.js";
import {
  ACTS_ON_DESKTOP,
  type ActsOn,
  type DesktopAct,
} from "./foundations/protocol.js";
import type { LaunchResult } from "../proc/launcher.js";
import { paneKey, type TmuxHint } from "../tmux-hint.js";
import {
  typeInPane,
  type ClaudeInputEdge,
  type TypeResult,
} from "../claude-input/typing.js";
import { agentOf } from "../agents/registry.js";
import type { SessionId } from "./foundations/session-id.js";
import type { DaemonLogger } from "../utils/logger.js";
import { valueOf } from "../utils/logfmt.js";
import { KeyedSerialQueue } from "../utils/keyed-serial-queue.js";
import { clickLaunch, type ClickLaunch } from "./foundations/click-launch.js";
import { DaemonClosing } from "./foundations/verb-error.js";
import { failureOf } from "./foundations/host-failure.js";
import type { RunAct, RunEnd } from "./runs.js";
import type { Timekeeper } from "../time.js";

// An act the landing performs with the config files, not here.
export type HostAct = Exclude<Act, { kind: "approve-repo" | "run" }> | RunAct;
type Of<K extends HostAct["kind"]> = Extract<HostAct, { kind: K }>;

// [LAW:types-are-the-program] How an act ended as the host holds it: what its
// renderer is told, or that the act is the desktop's to carry out, which is the
// act itself, to be handed to the URL handler that forwarded its click. Its
// renderer is told `ok`: the daemon's part is done.
export interface ForDesktop {
  readonly kind: "desktop";
  readonly act: DesktopAct;
}
export type HostOutcome = EffectOutcome | ForDesktop;

// The act the desktop carries out, when the act says it does; every other act
// is only ever performed here.
async function desktopActOf(act: HostAct): Promise<DesktopAct | null> {
  switch (act.kind) {
    case "copy":
      return { kind: "copy", text: act.text };
    case "open": {
      // [LAW:effects-at-boundaries] Only the remote filesystem can tell the
      // desktop whether this path should open as an editor or a workspace.
      const entry = await stat(act.target);
      if (!entry.isFile() && !entry.isDirectory())
        throw new Error(
          `cannot open ${act.target}: expected a file or directory`,
        );
      return { kind: "open", target: act.target, file: entry.isFile() };
    }
    case "type-slash":
    case "launch-agent":
    case "run":
      return null;
  }
}

export interface ActPrograms {
  readonly launch: (launch: ClickLaunch) => Promise<LaunchResult>;
  // Reading the prompt and typing into it must use the same tmux session.
  readonly claudeInput: ClaudeInputEdge;
}

export interface ActDeps {
  // Runs each pane's queue of acts as a clock task of its own.
  readonly detach: Timekeeper["detach"];
  // [LAW:effects-at-boundaries] The host selects the launch environment for
  // the session that drew this click. Both tmux operations share the selection.
  readonly programsFor: (session: SessionId | null) => ActPrograms;
  readonly run: (run: RunAct) => Promise<RunEnd>;
  // [LAW:effects-at-boundaries] Opens the agent's window in the session's
  // environment (src/daemon/agent-window.ts).
  readonly launchAgent: (act: Of<"launch-agent">) => Promise<RunEnd>;
  // Whether the daemon's close has begun: no act starts after it.
  readonly closing: () => boolean;
  readonly log: DaemonLogger;
}

// Runs can continue after the click reply. Other acts report their outcome
// as part of that reply.
export const outlives = (act: HostAct): act is Of<"run"> => act.kind === "run";

// How an act's line and its reason name it.
function nameOf(act: HostAct): string {
  switch (act.kind) {
    case "copy":
    case "open":
      return act.kind;
    case "type-slash":
      return act.line;
    case "launch-agent":
      return `launch ${act.agent}`;
    case "run":
      return `run ${act.action}`;
  }
}

// [LAW:types-are-the-program] How an act ended: its outcome, and what its
// line says of it — what it did, or why it did not.
type Done = RunEnd;
const did = (said: string): Done => ({ outcome: { kind: "ok" }, said });
const not = (outcome: Exclude<EffectOutcome, { kind: "ok" }>): Done => ({
  outcome,
  said: outcome.reason,
});

// An act that ended by being handed to the desktop. Only the desktop's branch
// of `performed` makes one: no performer in the table can.
interface HandedOn {
  readonly outcome: ForDesktop;
  readonly said: string;
}

// [LAW:single-enforcer] An act's line, in the one format, whoever says it: what
// it did or why it did not, or that it was handed to the desktop.
const actLine = (
  act: HostAct,
  outcome: HostOutcome["kind"],
  said: string,
): string =>
  `act kind=${act.kind} sid=${valueOf(act.session ?? "-")} id=${act.id} outcome=${outcome} — ${nameOf(act)}: ${said}`;

export class Acts {
  // [LAW:no-ambient-temporal-coupling] Serialize actions that share a
  // destination, whether a particular pane or the Mac keyboard.
  private readonly turns: KeyedSerialQueue<string>;
  private readonly performers: {
    readonly [K in HostAct["kind"]]: (act: Of<K>) => Promise<Done>;
  };

  constructor(private readonly deps: ActDeps) {
    this.turns = new KeyedSerialQueue(
      deps.detach,
      (target) => `acts in ${target}`,
    );
    this.performers = {
      copy: (act) =>
        clickLaunch(
          deps.programsFor(act.session).launch,
          {
            bin: "/usr/bin/pbcopy",
            args: [],
            stdinInput: act.text,
            category: "click.pbcopy",
          },
          "pbcopy",
          "copied",
        ),
      open: (act) =>
        clickLaunch(
          deps.programsFor(act.session).launch,
          {
            bin: "/usr/bin/open",
            args: ["-a", "Visual Studio Code", act.target],
            category: "click.open",
          },
          'open -a "Visual Studio Code"',
          `opened ${act.target}`,
        ),
      "type-slash": async (act) => {
        const typed = await this.typed(act);
        return typed.kind === "typed"
          ? did(`typed into ${typed.pane}`)
          : not({ kind: "refused", reason: typed.reason });
      },
      run: (act) => deps.run(act),
      "launch-agent": (act) => deps.launchAgent(act),
    };
  }

  // All local sessions share the same keyboard, even in separate windows.
  inKeyboardTurn<Result>(act: () => Promise<Result>): Promise<Result> {
    return this.turns.run("mac-keyboard", () => {
      if (this.deps.closing()) throw new DaemonClosing("keyboard act");
      return act();
    });
  }

  // [LAW:single-enforcer] A bar-pane split and input typing share the
  // pane's queue. Admission happens when the act reaches the head.
  inPaneTurn<Result>(
    pane: TmuxHint,
    act: () => Promise<Result>,
  ): Promise<Result> {
    return this.turns.run(paneKey(pane), () => {
      if (this.deps.closing()) throw new DaemonClosing("pane act");
      return act();
    });
  }

  // The line is typed in the prompt protocol of the agent the act names. The
  // act's agent and pane are the live request's the click was drawn from, so
  // the line goes to the pane the click saw, read as the agent it saw.
  // [LAW:parse-dont-validate] The agent crosses the renderer's wire as an id:
  // the renderer refuses, with its reason, every click on an agent that
  // takes no pane input, so one arriving here is a defect, thrown.
  private typed(act: Of<"type-slash">): Promise<TypeResult> {
    const { actions, displayName } = agentOf(act.agent);
    if (actions.kind !== "pane")
      throw new Error(
        `${act.line} was not typed: ${displayName} takes no pane input`,
      );
    return this.inPaneTurn(act.pane, () =>
      typeInPane(this.deps.programsFor(act.session).claudeInput)(
        act.pane,
        act.line,
        actions.driver,
      ),
    );
  }

  // [LAW:dataflow-not-control-flow] One act, by its kind's performer, or
  // handed to the desktop when its click's writer runs there. A throw is
  // classified once, here: a refusal the user can act on, the daemon's close,
  // or a failure.
  async perform(act: HostAct, actsOn: ActsOn): Promise<HostOutcome> {
    const { outcome, said } = this.deps.closing()
      ? not({ kind: "closing", reason: "the daemon is closing" })
      : await this.performed(act, actsOn);
    // [LAW:nothing-unseen] An act handed to the desktop is said on its act line
    // as any act is.
    this.deps.log(
      outcome.kind === "ok" ||
        outcome.kind === "closing" ||
        outcome.kind === "desktop"
        ? "info"
        : "warn",
      actLine(act, outcome.kind, said),
    );
    return outcome.kind === "ok" || outcome.kind === "desktop"
      ? outcome
      : { ...outcome, reason: `${nameOf(act)}: ${outcome.reason}` };
  }

  private async performed(
    act: HostAct,
    actsOn: ActsOn,
  ): Promise<Done | HandedOn> {
    try {
      // [LAW:effects-at-boundaries] The desktop's acts are decided against the
      // filesystem the click was drawn on, so a path gone since the draw fails
      // here, as an act's own failure does.
      // [LAW:dataflow-not-control-flow] exception: only a copy and an open have
      // a form the desktop carries out; every other kind is performed here
      // whatever the destination, so the branch is on whether one exists.
      const desktop =
        actsOn === ACTS_ON_DESKTOP ? await desktopActOf(act) : null;
      if (desktop !== null)
        return {
          outcome: { kind: "desktop", act: desktop },
          said: "delegated to the desktop",
        };
      // [LAW:types-are-the-program] exception: the table is keyed by kind,
      // which the compiler cannot carry from the act to its performer.
      return await (
        this.performers[act.kind] as (act: HostAct) => Promise<Done>
      )(act);
    } catch (thrown) {
      const failure = failureOf(thrown);
      switch (failure.kind) {
        case "bad-request":
          return not({ kind: "refused", reason: failure.message });
        case "closing":
          return not({ kind: "closing", reason: failure.message });
        default:
          return not({ kind: "failed", reason: failure.message });
      }
    }
  }
}
