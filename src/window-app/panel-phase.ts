import type { PanelPresence } from "../bar-window/panel-protocol.js";
import type { SwitchAnimation } from "../config/animation-settings.js";

// [LAW:types-are-the-program] A handoff that holds or juices the bar freezes
// it on its last picture, with the switch animation it left with, until the
// handoff gives the bar back.
export type PanelFreeze =
  | { readonly kind: "thawed"; readonly departure?: undefined }
  | {
      readonly kind: "frozen";
      readonly departure: SwitchAnimation | undefined;
    };
export const THAWED: PanelFreeze = { kind: "thawed" };

// What a panel's page owes the person. An idle page draws nothing. A current
// page keeps its view up to date, because its pixels can appear without
// notice. A live page also runs its clock: motion, previews and the painter.
export type PanelPhase = "idle" | "current" | "live";

export interface PanelDuty {
  readonly samples: boolean;
  readonly clock: boolean;
}
export const PANEL_DUTY: Readonly<Record<PanelPhase, PanelDuty>> = {
  idle: { samples: false, clock: false },
  current: { samples: true, clock: false },
  live: { samples: true, clock: true },
};

// Native places a panel only once its view has rows, so an empty panel keeps
// its view current until the rows that bring it on screen arrive.
const BY_PRESENCE: Readonly<
  Record<PanelPresence, Readonly<Record<"empty" | "filled", PanelPhase>>>
> = {
  ready: { empty: "live", filled: "live" },
  covered: { empty: "current", filled: "current" },
  hidden: { empty: "current", filled: "idle" },
  unavailable: { empty: "current", filled: "idle" },
};

// [LAW:single-enforcer] The one place a panel's phase is decided.
export function panelPhase(
  presence: PanelPresence,
  freeze: PanelFreeze,
  rows: number,
): PanelPhase {
  if (freeze.kind === "frozen") return "idle";
  return BY_PRESENCE[presence][rows === 0 ? "empty" : "filled"];
}
