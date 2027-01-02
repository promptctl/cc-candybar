import { vertices } from "./arrangement.js";
import { regionId, type RegionId } from "./bonds.js";
import type { Division, Piece } from "./division.js";
import { compare, turn } from "./planar.js";
import { compareContours, Region, rimEdges, type RimEdge } from "./region.js";
import { materialLoops } from "./seams.js";

export interface Support<S extends symbol> {
  readonly holds: (id: RegionId) => boolean;
  readonly select: (ids: Iterable<RegionId>) => {
    readonly division: Division<S>;
    readonly remainder?: {
      readonly id: RegionId;
      readonly support: Support<S>;
    };
  };
}

type Wall<S extends symbol> = RimEdge<S> & { readonly key: string };
type Rim<S extends symbol> = Map<string, Wall<S>>;

// A shared atomic wall has exactly two opposite directed spans.
function toggle<S extends symbol>(rim: Rim<S>, wall: Wall<S>) {
  if (!rim.delete(wall.key)) rim.set(wall.key, wall);
}

function byPosition(a: RimEdge<symbol>, b: RimEdge<symbol>) {
  return compare(a.start, b.start) || compare(a.end, b.end);
}

// [LAW:locality-or-seam] Index the issued cells once. A subsequent selection
// needs only the old perimeter and the walls of the departing material.
export function support<S extends symbol>(
  pattern: Division<S>,
  issue: (source: Region<S>, parts: ReadonlyArray<Piece<S>>) => Division<S>,
): Support<S> {
  const vertex = vertices<S>();
  const outside: Rim<S> = new Map();
  const cells = new Map(
    pattern.parts.map(({ id, region }) => {
      const walls = Array.from(rimEdges(region), (edge) => {
        const a = vertex(edge.start),
          b = vertex(edge.end);
        const key = a.key < b.key ? a.key + "/" + b.key : b.key + "/" + a.key;
        const wall = { key, start: a.point, end: b.point };
        toggle(outside, wall);
        return wall;
      });
      return [id, { region, walls }] as const;
    }),
  );

  function holding(
    source: Region<S>,
    rim: Rim<S>,
    gone: ReadonlySet<RegionId>,
  ): Support<S> {
    const holds = (id: RegionId) => cells.has(id) && !gone.has(id);
    return Object.freeze({
      holds,
      select(ids: Iterable<RegionId>) {
        const next = new Set(gone);
        const chosen: RegionId[] = [];
        for (const id of ids) {
          if (!cells.has(id) || next.has(id))
            throw RangeError("expected distinct supported members");
          next.add(id);
          chosen.push(id);
        }
        if (!chosen.length) throw RangeError("empty release");
        // A lone survivor already moves independently. Give it its original
        // material name and leave its connections in charge of any restraint.
        if (next.size === cells.size - 1) {
          chosen.push(pattern.parts.find((p) => !next.has(p.id))!.id);
        }
        const complete = gone.size + chosen.length === cells.size;
        if (complete && !gone.size) return { division: pattern };

        const left = new Map(rim);
        const parts: Array<Piece<S>> = chosen.map((id) => {
          const { region, walls } = cells.get(id)!;
          const fresh: Array<RimEdge<S>> = [];
          for (const { key, start, end } of walls) {
            if (!rim.has(key)) fresh.push(Object.freeze({ start, end }));
            toggle(left, { key, start: end, end: start });
          }
          return { id, region, newEdges: Object.freeze(fresh) };
        });
        parts.sort((a, b) => compareContours(a.region, b.region));
        if (complete) return { division: issue(source, parts) };

        // Judge representability once, after every selected neighbour has
        // left. An intermediate, point-pinched shape may never exist.
        // Keep both endpoints of every paired span. A later installation
        // of this division must still match each seam to its neighbour.
        // Only the unpaired rim can lose redundant collinear vertices.
        const fresh: Array<RimEdge<S>> = [];
        const contours = materialLoops([...left.values()]).map((loop) => {
          const corners = [];
          for (const [i, { key, start, end }] of loop.entries()) {
            const previous = loop.at(i - 1)!;
            const paired = !rim.has(key);
            if (paired) fresh.push(Object.freeze({ start, end }));
            if (
              paired ||
              !rim.has(previous.key) ||
              turn(previous.start, start, end)
            )
              corners.push(start);
          }
          return corners;
        });
        const region = new Region(source.representation, contours);
        const id = regionId();
        parts.push({
          id,
          region,
          newEdges: Object.freeze(fresh.sort(byPosition)),
        });
        return {
          division: issue(source, parts),
          remainder: { id, support: holding(region, left, next) },
        };
      },
    });
  }
  return holding(pattern.source, outside, new Set());
}
