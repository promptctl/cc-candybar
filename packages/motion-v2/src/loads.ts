import type {
  Bind,
  Components,
  Point,
  Quantity,
  Subject,
} from "./description.js";

// [LAW:one-way-deps] Only mechanics constrains which spaces and units can
// describe a load. A point in an artwork or screen frame is still a point.
export type PhysicalFrame<Id extends symbol> =
  | "world"
  | (symbol extends Id ? never : { readonly local: Id });
export type LoadReceiver = Subject<
  symbol,
  { accepts: "N" } | { accepts: "N s" }
>;

// [LAW:locality-or-seam] A load needs the chosen endpoint, its frame and
// its unit. Paint and other capabilities impose no work on the sender.
type Load<T extends LoadReceiver> = T extends LoadReceiver
  ? Components<Quantity<T["accepts"]>> & {
      readonly target: Readonly<Pick<T, keyof LoadReceiver>>;
      readonly at: Point<PhysicalFrame<T["id"]>>;
    }
  : never;

export type AppliedLoad<T extends LoadReceiver> = Load<
  Bind<Bind<T, "id">, "accepts">
>;
