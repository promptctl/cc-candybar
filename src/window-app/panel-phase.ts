import type { PanelPresence } from "../bar-window/panel-protocol.js";
import type { SwitchAnimation } from "../config/animation-settings.js";

// A hold can freeze the picture before the renderer supplies its departure.
export interface PanelFreeze {
  readonly departure: SwitchAnimation | undefined;
}

// [LAW:types-are-the-program] These are the only possible duties. A clock
// belongs to a sampling page, and a handoff owns the frozen picture.
const frozen = { kind: "frozen", samples: false, clock: false } as const;
const idle = { kind: "idle", samples: false, clock: false } as const;
const current = { kind: "current", samples: true, clock: false } as const;
const live = { kind: "live", samples: true, clock: true } as const;

// Native can't place an empty panel. Even an ordered-out page keeps
// sampling until it can ask for its first rows.
const away = { empty: current, filled: idle };
const byPresence = {
  ready: { empty: live, filled: live },
  covered: { empty: current, filled: current },
  hidden: away,
  unavailable: away,
} satisfies Record<
  PanelPresence,
  {
    empty: typeof current | typeof live;
    filled: typeof idle | typeof current | typeof live;
  }
>;

export function panelPhase(
  presence: PanelPresence,
  freeze: PanelFreeze | undefined,
  height: number,
  occluded = false,
) {
  if (occluded) return idle;
  if (freeze) return frozen;
  return byPresence[presence][height === 0 ? "empty" : "filled"];
}
