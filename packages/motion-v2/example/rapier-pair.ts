import type { Sample, Tick } from "@promptctl/candymotion";
import type { AssemblyFrame, BodyId } from "@promptctl/candymotion/rapier";
export function pair(id: BodyId, base: BodyId) {
  return function picture({
    tick,
    revision,
    result: frame,
  }: Sample<AssemblyFrame> & { tick: Tick }) {
    return {
      tick: tick.value,
      revision,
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
