import {
  LANES,
  LANE_NAMES,
  type Lane,
  type LaneSwitches,
} from "./config/lanes.js";
import { VERB_SET_STATE, type AdmittedClick } from "./click/wire.js";
import type { SessionId } from "./daemon/foundations/session-id.js";
import { tmuxPaneOf, type TmuxState } from "./tmux-hint.js";

export type RendererChoice = "native" | Lane;
export interface RendererOption {
  choice: RendererChoice;
  label: string;
  selected: boolean;
  description: string;
  unavailable?: string;
}

// [LAW:one-source-of-truth] A is the native bar with all push lanes off. A
// session may have several lanes on from the menu until it makes a single pick.
export function rendererOptions(
  enabled: LaneSwitches,
  tmux: TmuxState | undefined,
  ssh: boolean,
  platform: NodeJS.Platform,
): RendererOption[] {
  const pane = tmuxPaneOf(tmux);
  const needsPane =
    tmux === null
      ? "This renderer needs a tmux pane; this session has none."
      : pane.kind === "refused"
        ? pane.reason
        : undefined;
  const unavailable: Record<Lane, string | undefined> = {
    statusline: undefined,
    pane: needsPane,
    window: platform !== "darwin" ? "Requires a macOS host." : needsPane,
  };
  const descriptions: Record<Lane, string> = {
    statusline:
      "Animates the native bar when Claude is running under Candybar’s attach launcher. Otherwise resume with the launcher to see animation.",
    pane: "Shows the bar in a separate tmux pane.",
    window: ssh
      ? "The WebKit window opens on the macOS host and needs an attached graphical terminal there. SSH does not display it on your laptop."
      : "Shows the bar in a WebKit window following the local terminal.",
  };
  return [
    {
      choice: "native",
      label: "Native statusline (A)",
      description:
        "Claude refreshes the ordinary statusline. Works over plain SSH.",
      selected: LANE_NAMES.every((lane) => !enabled[lane]),
    },
    ...LANE_NAMES.map((choice) => ({
      choice,
      label: LANES[choice].label,
      selected: enabled[choice],
      description: descriptions[choice],
      unavailable: unavailable[choice],
    })),
  ];
}

// [LAW:single-enforcer] All three assignments land in one validated session
// state write, with the same undo history and redraw as the menu.
export function chooseRenderer(
  session: SessionId,
  choice: RendererChoice,
): AdmittedClick {
  return {
    scope: "session",
    session,
    verb: VERB_SET_STATE,
    steps: [
      {
        kind: "state-writes",
        writes: [
          {
            verb: VERB_SET_STATE,
            args: LANE_NAMES.flatMap((lane) => [
              LANES[lane].switch.setting,
              String(lane === choice),
            ]),
          },
        ],
      },
    ],
  };
}
