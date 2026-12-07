// A renderer's stored state (docs/design/host-and-renderer.md §7): what its
// profile keeps across its restarts, which the host reads, holds and hands in
// as the renderer is built, and which changes only by the writes the
// renderer's turns return.

import type { SessionId } from "../daemon/foundations/session-id";
import { isPlainObject } from "../config/loader/validate-core";
import type { Asked } from "../utils/outcome";
import { kept, type Kept } from "../daemon/foundations/stored-file";
import { isEditModeKey } from "../config/session-key";
import { menuOfKey } from "../config/menu-keys";
import { CLICK_ERROR_KEY, isMenuStateKey } from "../config/reserved-names";
import { isClickErrorRecord } from "../daemon/foundations/click-error";
import type { HistoryState, SessionHistory } from "./history-storage";

// [LAW:one-source-of-truth] Every store the profile holds, as it stands: each
// session's picks and its settings history, in recency order, oldest first.
// [LAW:types-are-the-program] Each part was parsed where it crossed: a file's
// load, which also drops the picks this build reads nothing of, or the wire,
// which reads their shape alone, since a pick is the writing renderer's.
export interface StoredState {
  readonly sessions: Readonly<Record<SessionId, SessionPicks>>;
  // Each session's config layer, as its file's text
  // (src/config/session-config.ts): the settings it picks. The picks above
  // are what else it holds.
  readonly configs: Readonly<Record<SessionId, string>>;
  readonly history: HistoryState;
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
// never cleared, so it would sit in the profile for good; a click error that
// does not parse would throw in every render of its session.
function retiredBecause(key: string, value: string): string | undefined {
  if (isEditModeKey(key)) return "no edit outlives the renderer";
  // [LAW:one-source-of-truth] Keep the two key/value pairs the old release saved.
  // Both keys still serve other members. Changing today's shared-menu key
  // encoder cannot change the spelling on an old profile's disk.
  if (
    (key === "candybar.tab" && value === "layout") ||
    (key === "menus._candybarZ00002epickers" && value === "toggles")
  )
    return `the "${value}" settings menu was retired and now starts closed`;
  if (isMenuStateKey(key) && menuOfKey(key) === undefined)
    return "no menu is keyed that way in this build";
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

// The profile's stores, empty: a profile nothing was ever stored under.
export const EMPTY_STORED_STATE: StoredState = {
  sessions: {},
  configs: {},
  history: {},
};

// [LAW:types-are-the-program] One entry of one store as a turn left it: a
// session's picks or history written, which null drops, or the session heard
// by a render, which moves it without changing what it holds. Either moves
// the entry to the end of its store's recency order, as the renderer's own
// store moved it.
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
      // [LAW:one-source-of-truth] A session's config layer rewritten: the
      // text it now is (null for none), and the text it was written from.
      // The host lands the difference between the two on the file as it
      // stands, so a hand edit to another setting is kept.
      readonly kind: "put";
      readonly store: "session-config";
      readonly key: SessionId;
      readonly value: string | null;
      readonly was: string | null;
    }
  | {
      readonly kind: "heard";
      readonly store: "session-state" | "settings-history";
      readonly key: SessionId;
    };
