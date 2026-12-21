// [LAW:one-source-of-truth] A RenderSelection as the daemon resolves it:
// `resolveEffectiveGlobals` over the session's picks (none by default — a
// session that has never clicked), with `over`'s fields in place of the ones a
// fixture builds itself (a decided palette or style no name installs, an
// effect memory). A fixture states only what it varies; every other field is
// the config's own, read the one way the bar reads it. An `over` field is laid
// on the finished resolution, so nothing is re-resolved under it: an installed
// theme or a preset is a `sessionPick`, which the resolution reads, never an
// `over` field, or its theme default and the preset's globals would not follow.
import type { DslConfig } from "../../../src/config/dsl-types";
import {
  declaredLane,
  drawnGlobals,
  resolveEffectiveGlobals,
  type EffectiveGlobals,
} from "../../../src/config/effective-globals";
import { drawingRenderer } from "../../../src/config/lanes";
import type { DrawSelection } from "../../../src/dsl/render";
import type { RenderedLine } from "../../../src/dsl/node-registry";
import { SessionEffects } from "../../../src/render/effect";
import type { FamilyName } from "../../../src/config/globals-fields";

// A fixture's selection: a draw's, whose renderer drawing it and effect
// memory a fixture states only when it varies them. A fixture holds the
// memory across the frames it draws, so it is the session's own.
export type RenderSelection = Omit<
  DrawSelection,
  FamilyName | "drawingRenderer" | "effects" | "stalePicks"
> &
  Partial<Pick<DrawSelection, "drawingRenderer">> & {
    readonly effects?: SessionEffects<RenderedLine>;
  } & EffectiveGlobals;

// [LAW:one-source-of-truth] The draw's selection for a fixture's. A fixture's
// session is a Claude Code session, whose statusline is shown, followed by no
// lane, so the renderer drawing it is the one `drawingRenderer` names for a
// session no lane follows; and one holding no effect memory draws with a
// fresh one, the effect's calm first frame.
export function drawnSelection(selection: RenderSelection): DrawSelection {
  const drawnBy = selection.drawingRenderer ?? drawingRenderer(declaredLane(selection, true), new Set());
  return {
    display: {},
    ...drawnGlobals(selection, drawnBy),
    effects: selection.effects ?? new SessionEffects<RenderedLine>(""),
  };
}

// [LAW:one-source-of-truth] A config's globals as the daemon resolves them
// for a session (none picked by default): what a fixture hands the payload
// build, read the one way the bar reads it rather than spelled field by field.
// The daemon reads which preset roots are authored from the user's own layer.
// A config handed here alone has none, so it authors none; a draw of a
// discovered load reads its user file's (scripts/lib/draw-fixtures/prepared-config.ts).
export const globalsFor = (
  config: DslConfig,
  sessionPick: (key: string) => string | null = () => null,
): EffectiveGlobals =>
  resolveEffectiveGlobals(config, sessionPick, () => false);

export const selectionFor = (
  config: DslConfig,
  over: Partial<RenderSelection> = {},
  sessionPick: (key: string) => string | null = () => null,
): RenderSelection => ({
  ...globalsFor(config, sessionPick),
  ...over,
});

// The session-pick reader for a fixed set of picks, as SessionState would answer.
export const picked =
  (picks: Readonly<Record<string, string>>) =>
  (key: string): string | null =>
    picks[key] ?? null;
