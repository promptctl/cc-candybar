import { launcherFollows } from "../daemon/foundations/protocol.js";
import type { CheckedRenderRequest } from "../renderer-interface/request-context.js";
import {
  isMalformedTmux,
  malformedTmuxError,
  type TmuxHint,
} from "../tmux-hint.js";
import { relaunchOf, type RelaunchableAgent } from "./launch.js";
import { agentOf } from "./registry.js";

// [LAW:types-are-the-program] Where a restart's keys reach the agent. In
// tmux, its own pane, addressed by id: a key the terminal receives goes to
// tmux's active pane, which the click on the bar pane made the bar pane.
// Outside tmux, the Mac keyboard, into the terminal in front.
export type RestartKeys =
  | { readonly kind: "pane"; readonly hint: TmuxHint }
  | { readonly kind: "keyboard" };

// [LAW:types-are-the-program] What a restart of this session would replace.
// `elsewhere` is a session that is attached, remote, or not the statusline's
// own parent process. `no-driver` is an agent whose definition cannot resume.
// `unreachable` is a session whose `$TMUX` names no server: its pane cannot
// be addressed, and the keyboard would type into tmux's active pane.
export type RestartTarget =
  | {
      readonly kind: "restartable";
      readonly pid: number;
      readonly agent: RelaunchableAgent;
      readonly keys: RestartKeys;
    }
  | { readonly kind: "elsewhere" }
  | { readonly kind: "no-driver" }
  | { readonly kind: "unreachable"; readonly reason: string };

// [LAW:single-enforcer] The renderer picker's offer and the click that acts
// on it both read this one answer.
export function restartTarget({
  hints,
  sighting,
}: Pick<CheckedRenderRequest, "hints" | "sighting">): RestartTarget {
  const { pid } = sighting;
  if (!pid || hints.ssh || hints.parentPid !== pid || launcherFollows(hints))
    return { kind: "elsewhere" };
  const agent = relaunchOf(agentOf(sighting.agent));
  if (agent === null) return { kind: "no-driver" };
  const { tmux } = hints;
  if (isMalformedTmux(tmux))
    return { kind: "unreachable", reason: malformedTmuxError(tmux.malformed) };
  return {
    kind: "restartable",
    pid,
    agent,
    keys: tmux === null ? { kind: "keyboard" } : { kind: "pane", hint: tmux },
  };
}
