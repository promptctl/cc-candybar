import { joinOwners, type JoinOwners } from "@promptctl/rich-js";
import { partKey, type Part } from "./part.js";
import { placementKeyScope } from "../config/placement-identity.js";
import {
  animationAt,
  type FrameClock,
  type RowItem,
  type RowName,
} from "./effect.js";
import { runOf, runOnPalette } from "./frame.js";
import { isErrorRed } from "./segment-color.js";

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
interface PublishedParts {
  readonly clock: FrameClock;
  readonly transitions: boolean;
  readonly trace?: (
    id: string,
  ) => Readonly<Record<symbol, unknown>> | undefined;
  readonly menuRow?: RowName;
}

export function fittedRuns(
  items: readonly RowItem[],
  published?: PublishedParts,
): typeof runOf {
  const owners = new Map(
    items.map(({ owner, placement }) => {
      const reading = placement.motion;
      // [LAW:one-source-of-truth] Decorative flow follows the same speed and
      // phase as rich-js. An observed result still ages in real time.
      const flow =
        published && reading?.light?.kind === "flow"
          ? {
              at: animationAt(published.clock),
              speed: published.clock.timeline.rate,
            }
          : undefined;
      const part: Part | undefined = published && {
        kind: "body",
        key: placementKeyScope(placement),
        menuRow: published.menuRow,
        motion: reading && {
          ...reading,
          transitions: published.transitions,
          clock: flow,
        },
      };
      const metadata =
        part && published
          ? { ...published.trace?.(placement.id), [partKey]: part }
          : undefined;
      return [owner as object, { placement, metadata }] as const;
    }),
  );
  function key(owner: object): string {
    const item = owners.get(owner);
    if (!item)
      throw new Error("The join refers to a cell outside its fitted strip");
    return placementKeyScope(item.placement);
  }
  return (segment, depth) => {
    const anchor = segment.style?.anchor;
    for (let a = anchor; a; a = a.inner) {
      const item = owners.get(a.owner);
      if (item)
        return {
          ...runOnPalette(segment, depth, item.placement.palette),
          ...item.metadata,
        };
    }
    const join = joinOwners(anchor);
    // Semantic text must be painted by its placement. An unowned fragment
    // has no current palette and cannot safely use its cached foreground.
    if (segment.style && isErrorRed(segment.style))
      throw new Error("Semantic text has no fitted placement");
    const run = runOf(segment, depth);
    return join && published ? { ...run, [partKey]: joinPart(join, key) } : run;
  };
}
