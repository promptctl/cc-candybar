import type { FittedWebMotion } from "../bar-window/motion.js";

// [LAW:one-source-of-truth] A join occupies one interval, even if its paint
// comes from two different placements. An endcap names just one side.
export type Part =
  | {
      readonly kind: "body";
      readonly key: string;
      // One placement can own both the trigger and several dropped rows.
      readonly menuRow?: string;
      readonly motion?: Omit<FittedWebMotion, "key">;
    }
  | { readonly kind: "join"; readonly left: string; readonly right?: string }
  | {
      readonly kind: "join";
      readonly left?: undefined;
      readonly right: string;
    };

// [LAW:locality-or-seam] Renderer and host can be bundled separately. Enumerable symbols pass
// through link publication and are omitted by JSON.
export const partKey = Symbol.for("cc-candybar.window.part");
// Plain diagnostic text and decoded wire runs have no fitted placement.
export interface FittedRun {
  readonly [partKey]?: Part;
}

// [LAW:locality-or-seam] Rich runs and panel runs both keep placement
// metadata while in memory. Only their plain row types cross JSON.
export type WithParts<Row extends { readonly runs: readonly object[] }> = Omit<
  Row,
  "runs"
> & { readonly runs: ReadonlyArray<Row["runs"][number] & FittedRun> };
export function partOf(run: FittedRun): Part | undefined {
  return run[partKey];
}

// A separator travels with its left neighbour, a leading cap with its right.
export function paintOwner(part: Part) {
  return part.kind === "body" ? part.key : (part.left ?? part.right);
}

export function bodyOf(run: FittedRun) {
  const part = partOf(run);
  return part?.kind === "body" ? part.key : undefined;
}

// Several drops can belong to the same placement. Reflow moves the
// controls and their artwork together without changing their identity.
export function placementIdentity(owner: string, menuRow?: string) {
  return menuRow === undefined
    ? owner
    : "@menu/" + JSON.stringify([menuRow, owner]);
}

// [LAW:one-source-of-truth] A motion reading belongs to its fitted body.
// Reading a separator can never create another copy of a meter.
export function motionOf(run: FittedRun): FittedWebMotion | undefined {
  const part = partOf(run);
  return part?.kind === "body" && part.motion
    ? { ...part.motion, key: part.key }
    : undefined;
}
