import type { PanelView } from "../bar-window/page-engine.js";
import { panelRows } from "../bar-window/panel-rows.js";
import {
  BUTTONS,
  MODIFIERS,
  gestureName,
  PLAIN_CLICK,
} from "../click/gesture.js";
import { actionTarget, type DrawnLink } from "../render/drawn-link.js";
import { transitions } from "../render/frame.js";
import type { Instant } from "../utils/instant.js";
import type { WindowReader } from "./main.js";

type WindowDraw = NonNullable<ReturnType<WindowReader>>;
interface Anchor {
  readonly at: Instant;
  readonly local: number;
}

const actionOf = (link: DrawnLink) =>
  typeof link === "object" && link.kind === "action"
    ? link.region?.name
    : undefined;

// [LAW:no-ambient-temporal-coupling] A later renderer turn can move the
// clock. Keep the fitted scene on its own wall and monotonic readings.
export function panelInstant(anchor: Anchor, atMs: number): Instant {
  return (anchor.at + Math.max(0, atMs - anchor.local) / 1000) as Instant;
}

// [LAW:one-source-of-truth] Both hosts give the panel the same fitted rows,
// gesture targets and deadlines. Only the host owns the clock and receipt.
export function panelViewOf(
  fit: { draw: WindowDraw; anchor: Anchor } | undefined,
  host: {
    sampledAt: number;
    switchAnimation: PanelView["switchAnimation"];
    now(): number;
    commit(draw: WindowDraw): void;
  },
): PanelView {
  const { sampledAt, switchAnimation } = host;
  const draw = fit?.draw;
  const frame = draw?.frame;
  const sample = draw?.sample;
  const deadline = (next: number, at: Instant) =>
    Math.max(0, (next - at) * 1000);
  return {
    sampledAt,
    transitions: frame?.[transitions] === true,
    startupSeed: draw?.startupSeed,
    menu: draw?.menu ?? null,
    preview: draw?.preview,
    switchAnimation,
    nextChangeMs: fit
      ? deadline(fit.draw.frame.nextChange, panelInstant(fit.anchor, sampledAt))
      : Infinity,
    canvas:
      sample && fit
        ? {
            kind: "sampled",
            sample(atMs = host.now()) {
              const at = panelInstant(fit.anchor, atMs);
              const painted = sample(at);
              return (
                painted && {
                  rows: panelRows(painted, { actionOf }),
                  nextChangeMs: deadline(painted.nextChange, at),
                }
              );
            },
          }
        : { kind: "still" },
    commit() {
      if (draw) host.commit(draw);
    },
    rows: frame ? panelRows(frame, { actionOf, controls: true }) : [],
    target(press) {
      const link = frame?.rows[press.at.row]?.runs[press.at.run]?.link;
      const button = BUTTONS[press.button];
      if (link === undefined || button === undefined) return undefined;
      const gesture = gestureName({
        button,
        modifiers: new Set(MODIFIERS.filter((key) => press[key])),
      });
      const effects =
        typeof link === "object" && link.kind === "action"
          ? link.region?.gestures[gesture]
          : undefined;
      return JSON.stringify(
        effects
          ? actionTarget(effects)
          : gesture === PLAIN_CLICK
            ? link
            : undefined,
      );
    },
  };
}
