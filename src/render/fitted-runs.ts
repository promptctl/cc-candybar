import { joinedCell } from "@promptctl/rich-js";
import { motionKey } from "../bar-window/motion.js";
import { partKey, type Part } from "./part.js";
import { placementKeyScope } from "../config/placement-identity.js";
import { animationAt, type FrameClock, type RowItem } from "./effect.js";
import { runOf } from "./frame.js";

// [LAW:single-enforcer] Resolve the fitted owner's identity while the
// original anchors are still present. Samples use the same lookup. A link
// may stop halfway through a placement or span several of them.
export function fittedRuns(
  items: readonly RowItem[],
  clock: FrameClock,
  trace?: (id: string) => Readonly<Record<symbol, unknown>> | undefined,
): typeof runOf {
  const owners = new Map(
    items.map(({ owner, placement }) => {
      const reading = placement.motion;
      const motion =
        reading?.light?.kind === "flow"
          ? {
              ...reading,
              clock: { at: animationAt(clock), speed: clock.timeline.rate },
            }
          : reading;
      const part: Part = { kind: "body", key: placementKeyScope(placement) };
      const metadata = {
        ...trace?.(placement.id),
        [partKey]: part,
        [motionKey]: motion,
      };
      return [owner as object, metadata] as const;
    }),
  );
  const key = (owner: object | null) =>
    owner ? owners.get(owner)?.[partKey].key : undefined;
  return (segment, depth) => {
    const run = runOf(segment, depth);
    const anchor = segment.style?.anchor;
    for (let a = anchor; a; a = a.inner) {
      const item = owners.get(a.owner);
      if (item) return { ...run, ...item };
    }
    const join = joinedCell(anchor);
    if (!join) return run;
    // A plain separator reads neither background. A facing pair of caps
    // has two neighbours but each cap belongs to just the side it reads.
    const { left, right } = join.follows
      ? {
          left: join.reads.left?.owner ?? null,
          right: join.reads.right?.owner ?? null,
        }
      : join.neighbours;
    const part: Part = { kind: "join", left: key(left), right: key(right) };
    return { ...run, [partKey]: part };
  };
}
