import {
  area,
  capturePoint,
  intersectRegions,
  subtractRegions,
  uniteRegions,
  type Additions,
  type CombinedRegion,
  type Location,
  type Point,
  type Region,
} from "@promptctl/candymotion";

export type PaneOperation = "intersection" | "union" | "difference";

export interface LayoutRequest<R extends symbol> {
  readonly left: Region<R>;
  readonly right: Region<R>;
  readonly operation: PaneOperation;
  readonly mark: Point<R>;
}

type Layout<R extends symbol> = { readonly request: LayoutRequest<R> } & (
  | {
      readonly kind: "material";
      readonly material: CombinedRegion<R>;
      readonly area: number;
    }
  | { readonly kind: "touching" | "disjoint" | "empty" }
);

function layout<R extends symbol>(input: LayoutRequest<R>): Layout<R> {
  const { left, right, operation, mark } = input;
  const request = Object.freeze({
    left,
    right,
    operation,
    mark: Object.freeze(capturePoint(left.representation, mark)),
  });
  const measured = (material: CombinedRegion<R>): Layout<R> =>
    Object.freeze({
      request,
      kind: "material",
      material,
      area: area(material.region),
    });

  switch (operation) {
    case "intersection": {
      const result = intersectRegions(left, right);
      return result.kind === "overlap"
        ? measured(result.material)
        : Object.freeze({ request, kind: result.kind });
    }
    case "union":
      return measured(uniteRegions(left, right));
    case "difference": {
      const material = subtractRegions(left, right);
      return material
        ? measured(material)
        : Object.freeze({ request, kind: "empty" });
    }
  }
}

export function installLayout<W extends symbol, R extends symbol>(
  draft: Pick<Additions<W>, "admit">,
  initial: LayoutRequest<R>,
) {
  return draft.admit((): Location<Layout<R>, LayoutRequest<R>> => {
    let current = layout(initial);
    return {
      read: () => current,
      retain() {
        const reading = current;
        return () => reading;
      },
      prepare(input) {
        const proposed = layout(input);
        return {
          read: () => proposed,
          publish() {
            current = proposed;
            return undefined;
          },
        };
      },
      retire: () => undefined,
    };
  });
}
