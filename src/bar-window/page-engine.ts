import { ALL_GESTURES, HOVER, type Pointer } from "../click/gesture.js";
import type { PanelEvent } from "./panel-protocol.js";
import type { PaintWarning } from "../render/paint-failure.js";
import type { PanelRow } from "../render/picture.js";
import type { SwitchAnimation } from "../config/animation-settings.js";
import type { WindowPreview } from "../render/animations.js";

// [LAW:one-source-of-truth] The window can deliver every button chord and hover.
export const WINDOW_GESTURES: Pointer["gestures"] = [...ALL_GESTURES, HOVER];

// The helper supplies clock and IO to the portable renderer. Panels borrow
// rows derived from the same live state as the terminal's answers.
export interface WindowEnginePorts {
  monotonic(): number;
  threadCpuMs?(): number | null;
  warn(message: string): void;
  send(line: string): void;
  ended(reason: string): void;
  changed(session: string, leaving?: SwitchAnimation): void;
}
export interface PanelPaint {
  // A sampled paint can acknowledge acceptance just as a fitted view can.
  // A sample rejected by the painter never commits.
  commit?(): void;
  readonly rows: readonly PanelRow[];
  readonly nextChangeMs: number;
}
// Only sampled content can supply another frame without fitting a new view.
export type PanelCanvas =
  | {
      readonly kind: "sampled";
      sample(atMs?: number): PanelPaint | undefined;
    }
  | { readonly kind: "still" };

// Keep the bottom of the bar still across shorter tabs in the same open
// menu. Closing it returns all borrowed rows in one step.
export function panelHeight(
  rows: PanelPaint["rows"],
  previous: number,
): number {
  return rows.length < previous && rows.some((row) => row.role === "menu")
    ? previous
    : rows.length;
}

export interface PanelView extends PanelPaint {
  readonly sampledAt: number;
  readonly menu: string | null;
  readonly transitions: boolean;
  readonly switchAnimation?: SwitchAnimation;
  readonly startupSeed?: number;
  readonly preview?: WindowPreview;
  readonly canvas: PanelCanvas;
  commit(reason?: "presentation" | "press"): void;
  target(press: Extract<PanelEvent, { kind: "press" }>): string | undefined;
}
export interface WindowEngine {
  receive(line: string): void;
  paintFailed(session: string, warning: PaintWarning): void;
  height(session: string, pointer: Pointer): number;
  view(session: string, pointer: Pointer): PanelView;
}
export type WindowEngineFactory = (ports: WindowEnginePorts) => WindowEngine;
