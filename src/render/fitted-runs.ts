import { joinOwners, type JoinOwners } from "@promptctl/rich-js";
import { partKey, type Part } from "./part.js";
import { placementKeyScope } from "../config/placement-identity.js";
import {
  animationAt,
  type FrameClock,
  type RowItem,
  type RowName,
} from "./effect.js";
import { runOf } from "./frame.js";

// [LAW:parse-dont-validate] rich-js describes the two edges independently.
// Its strip supplies both for a separator, one for an endcap. A foreign
// anchor would make a different placement claim the join.
function joinPart(
  { left, right }: JoinOwners,
  key: (owner: object) => string,
): Part {
  if (left)
    return {
      kind: "join",
      left: key(left),
      right: right ? key(right) : undefined,
    };
  if (right) return { kind: "join", right: key(right) };
  throw new Error("A fitted join has no neighbour");
}

// [LAW:single-enforcer] Resolve the fitted owner's identity while the
// original anchors are still present. Samples use the same lookup. A link
// may stop halfway through a placement or span several of them.
export function fittedRuns(
  items: readonly RowItem[],
  clock: FrameClock,
  transitions: boolean,
  trace?: (id: string) => Readonly<Record<symbol, unknown>> | undefined,
  menuRow?: RowName,
): typeof runOf {
  const owners = new Map(
    items.map(({ owner, placement }) => {
      const reading = placement.motion;
      // [LAW:one-source-of-truth] Decorative flow follows the same speed and
      // phase as rich-js. An observed result still ages in real time.
      const flow =
        reading?.light?.kind === "flow"
          ? { at: animationAt(clock), speed: clock.timeline.rate }
          : undefined;
      const part: Part = {
        kind: "body",
        key: placementKeyScope(placement),
        menuRow,
        motion: reading && { ...reading, transitions, clock: flow },
      };
      const metadata = {
        ...trace?.(placement.id),
        [partKey]: part,
      };
      return [owner as object, metadata] as const;
    }),
  );
  function key(owner: object): string {
    const item = owners.get(owner);
    if (!item)
      throw new Error("The join refers to a cell outside its fitted strip");
    return item[partKey].key;
  }
  return (segment, depth) => {
    const run = runOf(segment, depth);
    const anchor = segment.style?.anchor;
    for (let a = anchor; a; a = a.inner) {
      const item = owners.get(a.owner);
      if (item) return { ...run, ...item };
    }
    const join = joinOwners(anchor);
    return join ? { ...run, [partKey]: joinPart(join, key) } : run;
  };
}
