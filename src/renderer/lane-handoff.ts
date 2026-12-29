// While a lane draws the bar elsewhere, Claude Code shows a handoff row: a button
// that draws the bar back in Claude Code's statusline, in case the place the
// lane draws it has broken, and the diagnostics indicator beside it, so an
// error is seen even where the lane's bar is not.
//
// [LAW:one-source-of-truth] Only the bytes Claude Code's statusline receives
// change: the lanes draw from the session's full render, which the feed is
// handed before this line replaces it (src/renderer/draw-bar.ts).

import type { SessionId } from "../daemon/foundations/session-id.js";
import type { LayerRole } from "../config/layer-role.js";
import type { DslConfig, RawDslConfig } from "../config/dsl-types.js";
import {
  DEFAULT_RENDERER,
  drawingRenderer,
  LANES,
  RENDERERS,
  RENDERER_SETTING,
  type DeclaredLane,
  type Lane,
  type Renderer,
} from "../config/lanes.js";
import type { LayerIdentities } from "../config/config-snapshot.js";
import {
  layerGuard,
  configWriteEffect,
  VERB_RESET_CONFIG,
} from "../click/wire.js";
import { actionTarget } from "../render/drawn-link.js";
import {
  diagnosticSpan,
  HANDOFF_SEVERITY,
  type ChannelMessage,
} from "../render/diagnostics.js";

// The lane the statusline hands the bar to: the one the session's renderer
// selects, when it draws the bar elsewhere and a subscriber follows it now — a
// choice alone draws nothing, and a lane whose setup failed or has yet to
// start leaves the bar here.
// [LAW:one-source-of-truth] The lane of the renderer drawing the session
// (`drawingRenderer`), when that lane draws the bar elsewhere.
export function handedOffTo(
  declared: DeclaredLane,
  following: ReadonlySet<Lane>,
): Lane | null {
  const { lane } = RENDERERS[drawingRenderer(declared, following)];
  return lane !== null && LANES[lane].handsOff ? lane : null;
}

// The way back: it resets the renderer, so the statusline draws the bar again.
export const HANDOFF_BUTTON = "[⟲ statusline]";

// [LAW:one-source-of-truth] Renderer belongs to the bar across presets.
// The project layer survives the handoff reset of personal layers.
export function rendererAfterReset(
  bundled: DslConfig,
  project: RawDslConfig,
): Renderer {
  return (
    project.globals?.renderer ?? bundled.globals.renderer ?? DEFAULT_RENDERER
  );
}

// The handoff resets the renderer in the writable personal layers when that
// returns the bar. The project file keeps its settings.
export function laneHandoff(
  sessionId: SessionId,
  writable: readonly LayerRole[],
  lane: Lane,
  remaining: Renderer,
  layerIds?: LayerIdentities,
): ChannelMessage {
  const personal = writable.filter((role) => role !== "project");
  const reason =
    personal.length === 0
      ? `No writable personal config layer for ${LANES[lane].called}`
      : RENDERERS[remaining].lane === lane
        ? `${RENDERERS[remaining].label} stays chosen by its config`
        : null;
  const line =
    reason === null
      ? diagnosticSpan(
          HANDOFF_BUTTON,
          actionTarget(
            personal.map((role) =>
              configWriteEffect(
                VERB_RESET_CONFIG,
                sessionId,
                role,
                RENDERER_SETTING,
                ...layerGuard(layerIds, role),
              ),
            ),
          ),
        )
      : diagnosticSpan(reason, null);
  return {
    severity: HANDOFF_SEVERITY,
    lines: [[line]],
  };
}
