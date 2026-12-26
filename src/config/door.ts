// The settings menu's door: its anchor and the disclosure it opens. Downhill
// of the settings menu (src/config/settings-menu.ts) and of edit mode, which
// lives inside the door (src/config/loader/edit-mode.ts), so both name one
// door [LAW:one-way-deps].

import { layoutComponent } from "../click/wire-value.js";
import { CLICK_MODE_KEY } from "./click-mode.js";
import { DISCLOSURE_OPEN, openDisclosureRef } from "./disclosure.js";
import { SETTINGS_NS } from "./reserved-names.js";

// [LAW:one-source-of-truth] THE anchor: one string that is simultaneously the
// segment name an author places in `root` to choose the menu's position, the
// name of the toggle segment the synthesis puts there, the disclosure's state
// variable, and its cycle action. Group sugar already spans those four with one
// `groups.<name>` string for the same reason — one name means the toggle's
// click and the body's `when` cannot address different keys.
export const SETTINGS_ANCHOR = `${SETTINGS_NS}menu`;
export const FPS_SEG = `${SETTINGS_NS}fps`;

// [LAW:types-are-the-program] Only these permanent cells own placement settings
// without a node in the authored layout. Their reserved names are their ids.
export const FIXED_PLACEMENTS = [
  SETTINGS_ANCHOR,
  FPS_SEG,
  CLICK_MODE_KEY,
] as const;
export type FixedPlacement = (typeof FIXED_PLACEMENTS)[number];
export const isFixedPlacement = (id: string): id is FixedPlacement =>
  FIXED_PLACEMENTS.some((name) => name === id);

// The open member of every binary disclosure this menu mints — each holds the
// CLOSED sentinel or this. The tab key is the accordion exception: it holds
// the open tab's name.
export const SETTINGS_OPEN = DISCLOSURE_OPEN;

// [LAW:one-source-of-truth] The door's disclosure as a ref rather than a gate
// string (each tab's is `tabRef`): every gate the menu builds — and every
// `(?)` nested inside them — derives from a ref, so the toggle that writes a
// key and the `when` that reads it cannot name different variables.
export const SETTINGS_REF = openDisclosureRef(SETTINGS_ANCHOR);

// [LAW:one-source-of-truth] The session key the diagnostics viewer is open
// under, written by the indicator the door carries (its `set`-int action, so
// every config's gate holds it) and by the viewer's own ‹ › ✕: the key of the
// message and page it shows (viewerKey), closed at any value no message in the
// draw's list has — ✕'s, or the key absent (src/render/diagnostics.ts).
export const DIAGNOSTICS_VIEWING = `${SETTINGS_NS}diagnostics`;
// What the viewer's ✕ writes: no message has it as its key.
export const DIAGNOSTICS_CLOSED = "0";

// [LAW:one-source-of-truth] The session key a config- or plugin-declared text
// panel is open under, written by any `view` action (whose gate admits only
// declared `view` segment names plus `PANEL_CLOSED`) and by the panel's ✕.
// [LAW:types-are-the-program] `:` passes `clickValue` and is forbidden in
// `layoutComponent` segment names, so no segment can collide with closed.
export const PANEL_VIEWING = `${SETTINGS_NS}panel`;
export const PANEL_CLOSED = ":";

// [LAW:one-source-of-truth] One wire target codec for `PANEL_VIEWING`: a bare
// segment name (`"<segment>"`) or a segment paired with the placement ID that
// triggered it (`"<segment>:<trigger>"`). Because `layoutComponent` forbids `:`,
// neither component can contain the separator and `PANEL_CLOSED` (`":"`) parses
// as null (closed) by construction.
export interface PanelTarget {
  readonly segment: string;
  readonly trigger: string | null;
}

// [LAW:no-silent-failure] Refuse malformed components loudly rather than
// silently dropping an invalid trigger or emitting an unparseable target.
export function encodePanelTarget(
  segment: string,
  trigger?: string | null,
): string {
  if (layoutComponent.parse(segment) === null) {
    throw new Error(
      `encodePanelTarget: invalid panel segment ${JSON.stringify(segment)} (${layoutComponent.rule})`,
    );
  }
  if (trigger === undefined || trigger === null) return segment;
  if (layoutComponent.parse(trigger) === null) {
    throw new Error(
      `encodePanelTarget: invalid panel trigger ${JSON.stringify(trigger)} (${layoutComponent.rule})`,
    );
  }
  return `${segment}:${trigger}`;
}

export function parsePanelTarget(raw: string): PanelTarget | null {
  if (raw === PANEL_CLOSED) return null;
  const parts = raw.split(":");
  if (parts.length === 1) {
    return layoutComponent.parse(parts[0]) !== null
      ? { segment: parts[0]!, trigger: null }
      : null;
  }
  if (parts.length === 2) {
    return layoutComponent.parse(parts[0]) !== null &&
      layoutComponent.parse(parts[1]) !== null
      ? { segment: parts[0]!, trigger: parts[1]! }
      : null;
  }
  return null;
}
