import { launcherFollows } from "../daemon/foundations/protocol.js";
import type { CheckedRenderRequest } from "../renderer-interface/request-context.js";
import { relaunchOf, type RelaunchableAgent } from "./launch.js";
import { agentOf } from "./registry.js";

// [LAW:types-are-the-program] What a restart of this session would replace.
// `elsewhere` is a session that is attached, remote, or not the statusline's
// own parent process. `no-driver` is an agent whose definition cannot resume.
export type RestartTarget =
  | {
      readonly kind: "restartable";
      readonly pid: number;
      readonly agent: RelaunchableAgent;
    }
  | { readonly kind: "elsewhere" }
  | { readonly kind: "no-driver" };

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
  return agent === null
    ? { kind: "no-driver" }
    : { kind: "restartable", pid, agent };
}
