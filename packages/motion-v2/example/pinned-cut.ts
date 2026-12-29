import {
  area,
  captureSurfacePoint,
  claim,
  createWorld,
  cut,
  locate,
  mapCut,
  measure,
  type Face,
} from "@promptctl/candymotion";
import { support } from "./anchor.js";
import type { sheet } from "./plate.js";
import { at, front, mark, plate } from "./plate.js";
import { result } from "./result.js";

const pieces = Symbol("pieces");
for (const reverse of [false, true])
  for (const moved of [false, true])
    for (const shift of [0, 10]) {
      const w = createWorld(Symbol("workshop"));
      const [original, pin, seat, mount] = result(
        w.edit((d) => {
          const original = d.install(
            { id: front.id, initial: plate },
            (r) => r,
          );
          const pin = d.install({ id: Symbol(), initial: mark(2, 0.5) }, (v) =>
            captureSurfacePoint<typeof sheet>(v),
          );
          const seat = d.slot({ id: Symbol(), initial: 1 });
          const mount = d.connect(["piece", "point", claim("seat")], {
            piece: original,
            point: pin,
            seat,
          });
          return [original, pin, seat, mount] as const;
        }),
      );
      const parts = cut(result(w.read(original)), at(2, 0), at(2, 4));
      const mapping = mapCut(
        front,
        pieces,
        reverse ? parts.slice().reverse() : parts,
        (region) => ({
          frame: pieces,
          x: measure(region).centroid.x > 2 ? shift : 0,
          y: 0,
        }),
      );
      const right = mapping.pieces.find(
        (part) => measure(part.region).centroid.x > 2,
      )!;
      function attempt(choice?: Face<typeof pieces>) {
        const decision = support(result(w.read(pin)), mapping, choice);
        return w.edit((d) => {
          const fragments = new Map(
            mapping.pieces.map(
              ({ region, front }) =>
                [
                  front.id,
                  d.install({ id: front.id, initial: region }, (r) => r),
                ] as const,
            ),
          );
          d.withdraw(original);
          // [LAW:types-are-the-program] Only an actual choice replaces the
          // required endpoint. Otherwise the existing mount still needs it.
          if (!decision.split) return [] as const;
          const piece = fragments.get(decision.anchor.face.id);
          if (!piece) return [] as const;
          d.withdraw(mount);
          d.withdraw(pin);
          const point = d.install(
            { id: Symbol(), initial: decision.anchor },
            (v) => captureSurfacePoint<typeof pieces>(v),
          );
          const next = d.connect(["piece", "point", claim("seat")], {
            piece,
            point,
            seat,
          });
          return [next, point, ...fragments.values()] as const;
        });
      }
      const published: number[] = [];
      const watch = result(w.trace([], (r) => published.push(r.revision)));
      const before = w.revision;
      const ambiguous = attempt();
      if (
        ambiguous.accepted ||
        ambiguous.cause !== "required endpoint" ||
        w.revision !== before ||
        published.length ||
        result(w.claimAt(seat))?.owner !== mount ||
        area(result(w.read(original))) !== 12
      )
        throw Error("refused split leaked");
      if (moved) result(w.set(pin, mark(0.5, 2)));
      const start = w.revision;
      const [owner, after, ...fragments] = result(
        attempt(moved ? undefined : right.front),
      );
      const accepted = result(w.claimAt(seat));
      if (
        !owner ||
        !after ||
        accepted?.owner !== owner ||
        w.revision !== start + 1 ||
        published.join() !==
          (moved ? [start, start + 1] : [start + 1]).join() ||
        w.read(original).accepted ||
        w.read(pin).accepted ||
        fragments.length !== 2
      )
        throw Error("partial acceptance");
      const endpoint = accepted.endpoints.find(
        (e) => e.role === "piece",
      )?.endpoint;
      const chosen = fragments.find((f) => f === endpoint);
      if (
        !chosen ||
        !accepted.endpoints.some(
          (e) => e.role === "point" && e.endpoint === after,
        )
      )
        throw Error("connection mismatch");
      const anchor = result(w.read(after));
      const region = result(w.read(chosen));
      const source = mapping.sourceAt(anchor);
      if (!source || source === "new surface" || source.face.id !== front.id)
        throw Error("missing inherited point");
      if (
        measure(region).centroid.x !== (moved ? 5 / 6 : 19 / 6) ||
        anchor.local.x !== (moved ? 0.5 : 2 + shift) ||
        source.local.x !== (moved ? 0.5 : 2) ||
        anchor.local.y !== (moved ? 2 : 0.5) ||
        locate(region, source.local) !== (moved ? "material" : "boundary") ||
        mapping.pieces.find((part) => part.front.id === anchor.face.id)
          ?.region !== region
      )
        throw Error("chose a stale point or wrong piece");
      if (
        fragments.some((f) => area(result(w.read(f))) !== 6) ||
        w.withdraw(chosen).accepted
      )
        throw Error("lost material or endpoint");
      watch.unsubscribe();
      result(w.dispose());
    }
