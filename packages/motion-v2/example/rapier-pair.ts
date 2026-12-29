import type { Point, Region } from "@promptctl/candymotion";
import type { AssemblyFrame, BodyId } from "@promptctl/candymotion/rapier";
import type { Stamp } from "./pictures.js";
export function pair(id: BodyId, base: BodyId) {
  return function picture(
    frame: Pick<AssemblyFrame, "get" | "contacts">,
    stamp: Stamp,
  ) {
    return {
      ...stamp,
      box: frame.get(id),
      support: frame.get(base),
      contacts: frame.contacts,
    };
  };
}
export type PartPicture = ReturnType<ReturnType<typeof pair>>;
export function impacts() {
  let response: number | undefined;
  return {
    record({
      contacts,
      box,
      support,
    }: Pick<PartPicture, "contacts" | "box" | "support">) {
      const began = contacts.find(
        (c) =>
          c.kind === "solved" &&
          c.began &&
          ((c.from === box?.id && c.to === support?.id) ||
            (c.to === box?.id && c.from === support?.id)),
      );
      if (began) response = began.interval.end.value;
    },
    get response() {
      return response;
    },
  };
}

// Project the surviving outline and its mark using the same body-local map.
export function outline<S extends symbol>(
  region: Region<S>,
  point: Point<NoInfer<S>>,
  metres: (p: Point<S>) => { readonly x: number; readonly y: number },
  ink: string,
  span: { width: number; height: number },
) {
  function vertex(p: Point<S>) {
    const { x, y } = metres(p);
    return { x, y };
  }
  return {
    contours: region.contours.map((loop) => loop.map(vertex)),
    mark: vertex(point),
    ink,
    span,
  };
}
