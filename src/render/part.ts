// [LAW:one-source-of-truth] A join occupies one interval, even if its paint
// comes from two different placements. An endcap names just one side.
export type Part =
  | { readonly kind: "body"; readonly key: string }
  | { readonly kind: "join"; readonly left: string; readonly right?: string }
  | {
      readonly kind: "join";
      readonly left?: undefined;
      readonly right: string;
    };

// [LAW:locality-or-seam] Renderer and host can be bundled separately. Enumerable symbols pass
// through link publication and are omitted by JSON.
export const partKey = Symbol.for("cc-candybar.window.part");
export function partOf(run: object): Part | undefined {
  return (run as { [partKey]?: Part })[partKey];
}
