// A menu visit has a source view and a destination view in one session.
// [LAW:effects-at-boundaries] The cursor moves between these views. Back
// installs a destination as state and never invokes the action that drew it.

import { observable, runInAction } from "mobx";
import { isEditModeKey, isNavigationKey } from "../config/session-key";
import type { StateWrite } from "../config/disclosure-nest";
import type { SessionStateRW } from "../renderer-interface/session-state";
import type { Gate } from "../daemon/foundations/validator-registry";
import { BadVerbArgs } from "../daemon/foundations/verb-error";
import type { SessionId } from "../daemon/foundations/session-id";
import type { StoredMoves } from "./stored-moves";
import type { StoreWrite } from "../renderer-interface/stored-state";
import {
  MAX_VISITS,
  type StoredNavigation,
  type ViewValue,
} from "../renderer-interface/navigation-storage";

// [LAW:types-are-the-program] A complete view of the configured menu keys.
// An absent key follows its config default. Config-authored disclosures and
// page cursors use the same representation as built-in menus.
export interface MenuContext {
  readonly gate: Gate;
}

interface MenuView {
  readonly values: ReadonlyMap<string, string>;
}

interface Visit {
  readonly from: MenuView;
  readonly to: MenuView;
}

// The visits a turn ended, one per session.
export type EndedVisits = ReadonlyMap<SessionId, Visit>;

// [LAW:types-are-the-program] The one place a visit joins a timeline, so every
// visit in one moved a key, which Back's search relies on: a visit that moved
// none leaves the timeline as it was.
function followedBy(timeline: Timeline, visit: Visit): Timeline {
  if (movedKeys(visit.from, visit.to).length === 0) return timeline;
  const visits = [...timeline.visits.slice(0, timeline.cursor), visit].slice(
    -MAX_VISITS,
  );
  return { visits, cursor: visits.length };
}

interface Timeline {
  readonly visits: readonly Visit[];
  readonly cursor: number;
}

const EMPTY: Timeline = { visits: [], cursor: 0 };

// [LAW:parse-dont-validate] A timeline as the host keeps it, and back: a
// turn reads a view as a map, and a view crosses as a list of pairs, which
// the wire's parse has read by the time it is taken.
const storedView = ({ values }: MenuView): ViewValue[] =>
  [...values].map(([key, value]) => ({ key, value }));
const viewOf = (values: readonly ViewValue[]): MenuView => ({
  values: new Map(values.map(({ key, value }) => [key, value])),
});
const storedTimeline = ({ visits, cursor }: Timeline): StoredNavigation => ({
  visits: visits.map(({ from, to }) => ({
    from: storedView(from),
    to: storedView(to),
  })),
  cursor,
});
const timelineOf = ({ visits, cursor }: StoredNavigation): Timeline => ({
  visits: visits.map(({ from, to }) => ({
    from: viewOf(from),
    to: viewOf(to),
  })),
  cursor,
});

// [LAW:one-source-of-truth] The gate supplies the menu's keys, and a key's
// kind says which of them Back restores.
const menuKeys = new WeakMap<Gate, readonly string[]>();
function capture(
  store: SessionStateRW,
  sid: SessionId,
  { gate }: MenuContext,
): MenuView {
  let keys = menuKeys.get(gate);
  if (keys === undefined) {
    keys = gate.listKeys().filter(isNavigationKey);
    menuKeys.set(gate, keys);
  }
  const values = new Map<string, string>();
  for (const key of keys) {
    const value = store.get(sid, key);
    if (value !== null) values.set(key, value);
  }
  return { values };
}

function movedKeys(from: MenuView, to: MenuView): string[] {
  return [...new Set([...from.values.keys(), ...to.values.keys()])].filter(
    (key) => from.values.get(key) !== to.values.get(key),
  );
}

// [LAW:types-are-the-program] A closed edit's steps are never destinations,
// by construction: edit mode's state lives only in its open edit, so no view
// outside it holds the value such a step went to.
// [LAW:single-enforcer] The search supplies both Back and its displayed
// depth. An overwritten control or an invalid destination skips its visit.
function previous(
  timeline: Timeline,
  current: MenuView,
  context: MenuContext,
): {
  readonly destination: MenuView | null;
  readonly depth: number;
  readonly invalid: ReadonlySet<Visit>;
} {
  const invalid = new Set<Visit>();
  const values = new Map(current.values);
  let destination: MenuView | null = null;
  let depth = 0;
  for (let cursor = timeline.cursor - 1; cursor >= 0; cursor--) {
    const visit = timeline.visits[cursor]!;
    // A visit is kept only if it moved a key (commit, landOutsideEdit), so its
    // step is never empty.
    const step = movedKeys(visit.from, visit.to).map((key) => ({
      key,
      from: visit.from.values.get(key),
      to: visit.to.values.get(key),
    }));
    if (
      !step.every(
        ({ key, from, to }) =>
          values.get(key) === to &&
          (from === undefined || context.gate.validate(key, from).ok),
      )
    ) {
      invalid.add(visit);
      continue;
    }
    for (const { key, from } of step) {
      if (from === undefined) values.delete(key);
      else values.set(key, from);
    }
    destination ??= { values: new Map(values) };
    depth++;
  }
  return { destination, depth, invalid };
}

interface RestoredView {
  readonly writes: ReadonlyArray<{
    readonly key: string;
    readonly value: string | null;
  }>;
  readonly discarded: number;
}

export interface NavigationTurn {
  choose(
    sessionId: SessionId,
    writes: readonly StateWrite[],
    context: () => MenuContext,
  ): void;
  back(sessionId: SessionId, context: MenuContext): RestoredView;
  commit(): EndedVisits;
}

// [LAW:locality-or-seam] What a click turn reads and moves of a session's
// visits. What the host is owed of them is their owner's (`drain`), so the
// open edit's own visits, which drain with the edit, have no drain to call.
export type Navigation = Pick<
  NavigationHistory,
  "take" | "stored" | "depth" | "begin" | "landOutsideEdit"
>;

export class NavigationHistory {
  private readonly timelines = observable.map<SessionId, Timeline>(undefined, {
    deep: false,
  });

  // [LAW:one-source-of-truth] Where a session whose visits moved is owed to
  // the host: the session's own store, or the open edit that holds these
  // visits, whose whole value carries them.
  constructor(private readonly moved: StoredMoves) {}

  // [LAW:one-source-of-truth] A session's visits as the host hands them in,
  // which replace whatever was held of it.
  take(sessionId: SessionId, stored: StoredNavigation | null): void {
    runInAction(() => {
      if (stored === null) this.timelines.delete(sessionId);
      else this.timelines.set(sessionId, timelineOf(stored));
    });
  }

  // The host let go of the session: nothing is held or written back of it.
  release(sessionId: SessionId): void {
    this.moved.forget(sessionId);
    runInAction(() => this.timelines.delete(sessionId));
  }

  // A session's visits as the host keeps them, null for none.
  stored(sessionId: SessionId): StoredNavigation | null {
    const timeline = this.timelines.get(sessionId);
    return timeline === undefined ? null : storedTimeline(timeline);
  }

  // What the host has not yet been told: each session whose visits moved,
  // as they now stand, in the order they last moved.
  drain(): StoreWrite[] {
    return this.moved.drain(
      (key): StoreWrite => ({
        kind: "put",
        store: "navigation",
        key,
        value: this.stored(key),
      }),
    );
  }

  depth(
    sessionId: SessionId,
    store: SessionStateRW,
    context: MenuContext,
  ): number {
    const timeline = this.timelines.get(sessionId);
    return timeline === undefined || timeline.cursor === 0
      ? 0
      : previous(timeline, capture(store, sessionId, context), context).depth;
  }

  // [LAW:no-ambient-temporal-coupling] The transition and its navigation
  // cursor are staged alongside the click's settings. A guarded write that
  // does not land publishes neither.
  begin(
    store: SessionStateRW,
    choose: SessionStateRW["setBatch"],
  ): NavigationTurn {
    const before = new Map<
      SessionId,
      { readonly view: MenuView; readonly context: MenuContext }
    >();
    const next = new Map<SessionId, Timeline>();
    const ended = new Map<SessionId, Visit>();
    const timelineOf = (sid: SessionId) =>
      next.get(sid) ?? this.timelines.get(sid) ?? EMPTY;

    const endVisit = (sid: SessionId): void => {
      const start = before.get(sid);
      if (start === undefined) return;
      before.delete(sid);
      const visit = {
        from: start.view,
        to: capture(store, sid, start.context),
      };
      if (movedKeys(visit.from, visit.to).length === 0) return;
      ended.set(sid, visit);
      next.set(sid, followedBy(timelineOf(sid), visit));
    };

    return {
      choose: (sid, writes, contextOf) => {
        if (
          !before.has(sid) &&
          writes.some(({ key }) => isNavigationKey(key))
        ) {
          const context = contextOf();
          before.set(sid, { view: capture(store, sid, context), context });
        }
        choose(sid, writes);
      },
      back: (sid, context) => {
        endVisit(sid);
        const timeline = timelineOf(sid);
        const at = capture(store, sid, context);
        const { destination, invalid } = previous(timeline, at, context);
        const discarded = invalid.size;
        const cursor = Math.max(0, timeline.cursor - discarded - 1);
        next.set(sid, {
          visits: timeline.visits.filter((visit) => !invalid.has(visit)),
          cursor,
        });
        if (destination === null)
          throw new BadVerbArgs(
            `back: nothing to go back to${discarded > 0 ? ` (${discarded} step(s) over a view since gone, discarded)` : ""}`,
          );
        const writes = movedKeys(at, destination).map((key) => ({
          key,
          value: destination.values.get(key) ?? null,
        }));
        runInAction(() => {
          store.setBatch(
            sid,
            writes.flatMap(({ key, value }) =>
              value === null ? [] : [{ key, value }],
            ),
          );
          for (const { key, value } of writes)
            if (value === null) store.clear(sid, key);
        });
        return { writes, discarded };
      },
      commit: () => {
        for (const sid of before.keys()) endVisit(sid);
        this.publish(next);
        next.clear();
        return ended;
      },
    };
  }

  // [LAW:one-source-of-truth] The visit of a click that ends an edit, as its
  // writes land: outside the edit, without edit mode's keys, which end with
  // it. Every other visit the edit held ends with it.
  landOutsideEdit(visits: EndedVisits): void {
    const outside = (view: MenuView): MenuView => ({
      values: new Map([...view.values].filter(([key]) => !isEditModeKey(key))),
    });
    const next = new Map<SessionId, Timeline>();
    for (const [sid, visit] of visits) {
      const landed = { from: outside(visit.from), to: outside(visit.to) };
      next.set(sid, followedBy(this.timelines.get(sid) ?? EMPTY, landed));
    }
    this.publish(next);
  }

  private publish(timelines: ReadonlyMap<SessionId, Timeline>): void {
    runInAction(() => {
      for (const [sid, timeline] of timelines) {
        this.timelines.delete(sid);
        if (timeline.visits.length > 0) this.timelines.set(sid, timeline);
        this.moved.put(sid);
      }
    });
  }
}
