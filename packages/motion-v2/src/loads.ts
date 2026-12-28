import type { Components, Point, Quantity, Subject } from "./description.js";

// [LAW:one-way-deps] Only mechanics constrains which spaces and units can
// describe a load. A point in an artwork or screen frame is still a point.
export type PhysicalFrame<Id extends symbol> = "world" | { readonly local: Id };
export type LoadReceiver = Subject<
  symbol,
  { accepts: "N" } | { accepts: "N s" }
>;

// [LAW:types-are-the-program] Distribute over complete receivers so alternatives
// cannot exchange their local frames or units.
export type AppliedLoad<T extends LoadReceiver> = T extends LoadReceiver
  ? Components<Quantity<T["accepts"]>> & {
      // [LAW:locality-or-seam] Paint or other capabilities on T do not constrain the sender.
      readonly target: Pick<T, keyof LoadReceiver>;
      readonly at: Point<PhysicalFrame<T["id"]>>;
    }
  : never;
