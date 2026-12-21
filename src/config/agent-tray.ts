// The agent tray: one button per coding agent candybar can start. A click
// opens a tmux window beside the session's pane, in its project directory,
// running `cc-candybar launch <agent>`, so the agent starts under the bar.
//
// [LAW:one-type-per-behavior] A button is a `launch` action and nothing more:
// the agent's id is its data. The buttons come from the agents' own
// definitions (STARTABLE_AGENTS), so a definition that says how to start its
// agent adds a button and nothing here names an agent.

import { STARTABLE_AGENTS } from "../agents/registry.js";
import type { ActionDecl } from "./action.js";
import { LAUNCH_UNAVAILABLE } from "./lanes.js";

// The settings menu's session tab holds it, under the menu's own names.
export function agentTray(prefix: string): {
  readonly template: string;
  readonly actions: Readonly<Record<string, ActionDecl>>;
} {
  const action = (id: string) => `${prefix}${id}`;
  return {
    // [LAW:dataflow-not-control-flow] Every button is drawn wherever the tray
    // is laid. Where a launch cannot open a window each is drawn without a
    // link (`unavailable`, src/render/action.ts), and the tray says once what
    // it needs: every button launches through the one verb, so the verb's need
    // is the tray's.
    template:
      STARTABLE_AGENTS.map(
        ({ id, definition }) =>
          `{{ action "${action(id)}" "▶ ${definition.displayName}" }}`,
      ).join(" ") + `{{ with .${LAUNCH_UNAVAILABLE} }} {{ . }}{{ end }}`,
    actions: Object.fromEntries(
      STARTABLE_AGENTS.map(({ id }) => [action(id), { launch: id }]),
    ),
  };
}
