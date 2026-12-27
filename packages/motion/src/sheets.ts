import { MotionError, type Reading, type Clock } from "./contract.js";
import {
  fitted,
  type Layout,
  type LayoutCommit,
  type Member,
  type Placement,
  type Sheet,
  type Stamp,
} from "./layout.js";
import { displayClock } from "./scheduler.js";

type Artwork<T> =
  | Exclude<LayoutCommit<never>, { state: "ready" | "retired" }>
  | (Stamp & { readonly state: "ready" } & T);

export type SheetCommit<K> = Artwork<{
  readonly sheets: ReadonlyMap<K, Sheet>;
}>;

/** Host-fitted artwork with host-owned gestures. Publish a new ink canvas
 * for each changed texture. Coordinates are relative to the root. */
export function sheets<K extends string>(
  root: HTMLElement,
  commits: Reading<SheetCommit<K>>,
  clock?: Clock,
): Layout<K> {
  return artwork(
    root,
    commits,
    (_, commit) => {
      const placements = new Map<K, Member<Placement>>();
      for (const [key, sheet] of commit.sheets)
        placements.set(key, {
          status: "fitted",
          sheet: {
            ...sheet,
            source: key,
            generation: null,
            actionAt: () => null,
          },
        });
      return placements;
    },
    clock,
  );
}

export function artwork<K, T>(
  root: HTMLElement,
  commits: Reading<Artwork<T>>,
  prepare: (doc: Document, commit: T) => ReadonlyMap<K, Member<Placement>>,
  clock?: Clock,
): Layout<K> {
  const view = root.ownerDocument.defaultView;
  if (!view) throw new MotionError("The motion root needs a browser window");
  return {
    root,
    clock: clock ?? displayClock(view),
    [fitted]: {
      get() {
        const commit = commits.get();
        if (commit.state !== "ready") return commit;
        const { selection, revision } = commit;
        if (selection === null) return { state: "retired", revision };
        return {
          state: "ready",
          selection,
          revision,
          prepare: () => prepare(root.ownerDocument, commit),
        };
      },
      subscribe: (refresh) => commits.subscribe(refresh),
    },
  };
}
