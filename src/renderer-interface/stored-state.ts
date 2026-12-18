// A session's stored state (docs/design/host-and-renderer.md §7): what the
// host keeps of each session across renderer and daemon restarts, which it
// reads from the session's files as it hands the session to whichever
// renderer draws it, and which changes only by the writes the renderer's
// turns return.

import type { SessionId } from "../daemon/foundations/session-id";
import { isPlainObject } from "../config/loader/validate-core";
import type { Asked } from "../utils/outcome";
import { kept, type Kept } from "../daemon/foundations/stored-file";
import { isEditModeKey, retiredSharedPick } from "../config/session-key";
import { menuOfKey } from "../config/menu-keys";
import { readTransition, readDealTransition } from "./settings-transition.js";
import {
  SETTINGS_TRANSITION_KEY,
  DEAL_TRANSITION_KEY,
  CLICK_ERROR_KEY,
  isMenuStateKey,
  isPreviewKey,
} from "../config/reserved-names";
import { isClickErrorRecord } from "../daemon/foundations/click-error";
import type { SessionHistory } from "./history-storage";
import type { StoredNavigation } from "./navigation-storage";
import type { StoredEdit } from "./edit-storage";

// [LAW:one-source-of-truth] One session's stored state as its files hold it:
// each store's value, null for a store that holds nothing of it.
// [LAW:types-are-the-program] Each part was parsed where it crossed: a file's
// read, which also drops the picks this build reads nothing of, or the wire,
// which reads their shape alone, since a pick is the writing renderer's.
export interface StoredSession {
  readonly picks: SessionPicks | null;
  // The session's config layer, as its file's text
  // (src/config/session-config.ts): the settings it picks. The picks above
  // are what else it holds.
  readonly config: string | null;
  readonly history: SessionHistory | null;
  // Its menu visits outside an edit, which Back steps through.
  readonly navigation: StoredNavigation | null;
  // Its open edit, with the unsaved changes and the steps it holds.
  readonly edit: StoredEdit | null;
}

// [LAW:one-source-of-truth] A session the host hands a renderer with an
// input, read from its files as the input's slot came up: the renderer holds
// its stored state from this turn until a `retire` or `session-removed`
// lets go of it, and holds no session's it was not handed.
export interface HandedSession {
  readonly session: SessionId;
  readonly stored: StoredSession;
}

// [LAW:types-are-the-program] A session's picks hold at least one: a session
// holding none is no state, and takes no slot under a bound. Only the parse
// and the drop of retired keys make one.
declare const PICKS: unique symbol;
export type SessionPicks = Readonly<Record<string, string>> & {
  readonly [PICKS]: true;
};

export function parseSessionPicks(value: unknown): Asked<SessionPicks> {
  if (!isPlainObject(value))
    return { kind: "failed", reason: "is not an object" };
  const keys = Object.keys(value);
  if (keys.length === 0) return { kind: "failed", reason: "holds no picks" };
  const bad = keys.find((key) => typeof value[key] !== "string");
  return bad === undefined
    ? { kind: "ok", value: value as SessionPicks }
    : {
        kind: "failed",
        reason: `has a ${JSON.stringify(bad)} that is not a string`,
      };
}

// Why this build reads nothing of a stored pick, or undefined for one a
// render can read. A key no current spelling mints is never read again and
// never cleared, so it would sit in the session's file for good; a click error that
// does not parse would throw in every render of its session.
// Stored picks an older build saved under a switch this build replaced by
// the renderer setting, and under shared picks superseded by
// each renderer's own: dropped by name, as a pick nothing reads would sit
// in the session's file for good.
const RETIRED_SWITCH_KEYS: ReadonlySet<string> = new Set([
  "experimentalStatusline",
  "experimentalPane",
  "experimentalWindow",
]);

function retiredBecause(key: string, value: string): string | undefined {
  // [LAW:single-enforcer] Playback ends with the renderer that started it.
  if (isPreviewKey(key))
    return "animation preview state stays with its renderer";
  if (isEditModeKey(key))
    return "edit mode's keys are an open edit's, never the session's picks";
  // [LAW:one-source-of-truth] Keep the key/value pairs the old releases saved.
  // Both keys still serve other members. Changing today's shared-menu key
  // encoder cannot change the spelling on an old session file.
  if (
    (key === "candybar.tab" && value === "layout") ||
    (key === "menus._candybarZ00002epickers" &&
      (value === "toggles" || value === "renderer"))
  )
    return `the "${value}" settings menu was retired and now starts closed`;
  if (RETIRED_SWITCH_KEYS.has(key))
    return `the "${key}" switch was replaced by the renderer setting`;
  const retired = retiredSharedPick(key);
  if (retired !== undefined) return retired;
  if (isMenuStateKey(key) && menuOfKey(key) === undefined)
    return "no menu is keyed that way in this build";
  if (key === SETTINGS_TRANSITION_KEY && readTransition(value).kind !== "read")
    return "unreadable settings transition";
  if (key === DEAL_TRANSITION_KEY && readDealTransition(value).kind !== "read")
    return "unreadable deal transition";
  if (key === CLICK_ERROR_KEY && !isClickErrorRecord(value))
    return "not a record of a failed click this build reads";
  return undefined;
}

// [LAW:no-silent-failure] A session's picks load without the ones nothing in
// this build reads (edit mode's own, which would reopen a panel or a library
// on a bar with no edit, a menu key this build does not mint, a click error
// it cannot read, or a retired settings menu selection), each named in what
// the load dropped. A session left holding nothing takes no slot.
export function withoutRetiredKeys(
  picks: Readonly<Record<string, string>>,
): Asked<Kept<SessionPicks>> {
  const judged = Object.entries(picks).map(
    ([key, value]) => [key, value, retiredBecause(key, value)] as const,
  );
  const dropped = judged.flatMap(([key, , why]) =>
    why === undefined ? [] : [{ part: key, why }],
  );
  const held = judged.flatMap(([key, value, why]) =>
    why === undefined ? [[key, value] as const] : [],
  );
  return held.length === 0
    ? {
        kind: "failed",
        reason: `holds only picks this build reads nothing of: ${dropped.map(({ part, why }) => `${part} (${why})`).join(", ")}`,
      }
    : kept(Object.fromEntries(held) as SessionPicks, dropped);
}

// [LAW:types-are-the-program] One entry of one store as a turn left it: a
// session's picks, history, menu visits or open edit written, which null
// drops.
export type StoreWrite =
  | {
      readonly kind: "put";
      readonly store: "session-state";
      readonly key: SessionId;
      readonly value: SessionPicks | null;
    }
  | {
      readonly kind: "put";
      readonly store: "settings-history";
      readonly key: SessionId;
      readonly value: SessionHistory | null;
    }
  | {
      readonly kind: "put";
      readonly store: "navigation";
      readonly key: SessionId;
      readonly value: StoredNavigation | null;
    }
  | {
      readonly kind: "put";
      readonly store: "edit";
      readonly key: SessionId;
      readonly value: StoredEdit | null;
    }
  | {
      // [LAW:one-source-of-truth] A session's config layer rewritten: the
      // text it now is (null for none), and the text it was written from.
      // The host lands the difference between the two on the file as it
      // stands, so a hand edit to another setting is kept.
      readonly kind: "put";
      readonly store: "session-config";
      readonly key: SessionId;
      readonly value: string | null;
      readonly was: string | null;
    };
