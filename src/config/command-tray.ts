// The command tray: the slash commands typed into Claude Code most often, one
// click each from the bar (brandon-context-ceiling-xta.qhj).
//
// [LAW:one-type-per-behavior] A command button is a `slash` action and nothing
// more: the line is its data, typed through the one verb every slash click
// takes, so a user's own command button is one more action of the same shape.

import type { ActionDecl } from "./action.js";
import type { VariableDecl } from "./dsl-types.js";
import { confirmStep } from "./confirm-step.js";
import { slashLine } from "../claude-input/slash-line.js";

const COMMANDS = ["/compact", "/model"] as const;
const CLEAR = "/clear";

// [LAW:locality-or-seam] Instanced under any name prefix, like the
// quick-action tray: the bundled `commands` segment and the settings menu's
// `candybar.commands` are two instances of this one tray.
export function commandTray(prefix: string): {
  readonly template: string;
  readonly actions: Readonly<Record<string, ActionDecl>>;
  readonly variables: Readonly<Record<string, VariableDecl>>;
  readonly disarm: string;
} {
  const commandAction = (line: string) => `${prefix}${line.slice(1)}`;
  const typeClear = `${prefix}clear.slash`;
  // /clear throws the conversation away, so it takes two clicks.
  const clear = confirmStep(
    `${prefix}clear`,
    { arm: CLEAR, confirm: `${CLEAR} ✓ confirm` },
    [{ action: typeClear, when: "true" }],
  );
  // [LAW:dataflow-not-control-flow] The tray is drawn wherever it is laid.
  // Where a slash click cannot type, each button is drawn without a click
  // (`withheld`, src/render/action.ts), /clear as its bare line rather than a
  // confirm that could never fire, and the tray says once what it needs.
  const why = `(unavailable "${typeClear}")`;
  return {
    template:
      COMMANDS.map(
        (line) => `{{ action "${commandAction(line)}" "${line}" }} `,
      ).join("") +
      `{{ if eq ${why} "" }}${clear.template}` +
      `{{ else }}{{ action "${typeClear}" "${CLEAR}" }} {{ ${why} }}{{ end }}`,
    actions: {
      ...Object.fromEntries(
        COMMANDS.map((line) => [
          commandAction(line),
          { slash: slashLine(line) },
        ]),
      ),
      ...clear.actions,
      [typeClear]: { slash: slashLine(CLEAR) },
    },
    variables: clear.variables,
    disarm: clear.disarm,
  };
}
