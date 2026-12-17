// The agent tray: one button per coding agent candybar can start. A click
// opens a tmux window in the session's project directory running
// `cc-candybar launch <agent>`, so the agent starts under the bar.
//
// [LAW:one-type-per-behavior] A button is a `run` action and nothing more:
// the agent's id is its data. The buttons come from the agents' own
// definitions (STARTABLE_AGENTS), so a definition that says how to start its
// agent adds a button and nothing here names an agent.

import { STARTABLE_AGENTS } from "../agents/registry.js";
import type { ActionDecl } from "./action.js";
import type { VariableDecl } from "./dsl-types.js";
import { NEEDS_TMUX } from "./lanes.js";

// The settings menu's session tab holds it, under the menu's own names.
export function agentTray(prefix: string): {
  readonly template: string;
  readonly actions: Readonly<Record<string, ActionDecl>>;
  readonly variables: Readonly<Record<string, VariableDecl>>;
} {
  const unavailable = `${prefix}unavailable`;
  const action = (id: string) => `${prefix}${id}`;
  return {
    // [LAW:dataflow-not-control-flow] Every button is drawn wherever the tray
    // is laid; where it cannot open a window each is drawn without a link, and
    // the tray says once what it needs.
    template:
      STARTABLE_AGENTS.map(
        ({ agent }) =>
          `{{ action "${action(agent.id)}" "▶ ${agent.displayName}" }}`,
      ).join(" ") + `{{ with .${unavailable} }} {{ . }}{{ end }}`,
    actions: Object.fromEntries(
      STARTABLE_AGENTS.map(({ agent }) => [
        action(agent.id),
        {
          // `remain-on-exit failed` keeps a window whose launch failed, so
          // the launch's own reason stays on screen.
          run: [
            "tmux",
            "new-window",
            "-c",
            "{{ .project_dir }}",
            "{{ .candybar_bin }}",
            "launch",
            agent.id,
            ";",
            "set-option",
            "-p",
            "remain-on-exit",
            "failed",
          ],
          env: {},
          refreshes: [],
          // The menu is no file; the window's directory is given above.
          cwd: null,
          unavailable,
        } satisfies ActionDecl,
      ]),
    ),
    variables: {
      [unavailable]: {
        kind: "template",
        template: `${NEEDS_TMUX}{{ if eq .candybar_bin "" }}needs a cc-candybar client that names its install{{ end }}`,
      },
    },
  };
}
