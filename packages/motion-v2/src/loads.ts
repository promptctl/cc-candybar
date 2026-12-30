import type {
  Bind,
  Components,
  Point,
  Quantity,
  Subject,
} from "./description.js";
import type { LocalFrame } from "./physical-point.js";

// [LAW:one-way-deps] Only mechanics constrains which spaces and units can
// describe a load. A point in an artwork or screen frame is still a point.
export type PhysicalFrame<Id extends symbol> =
  | "world"
  | (symbol extends Id ? never : LocalFrame<Id>);
type LoadUnit = "N" | "N s";
export type LoadReceiver<
  Id extends symbol = symbol,
  Unit extends LoadUnit = LoadUnit,
> = { [U in Unit]: Subject<Id, { accepts: U }> }[Unit];

// [LAW:locality-or-seam] A load needs the chosen endpoint, its frame and
// its unit. Paint and other capabilities impose no work on the sender.
type Load<T extends LoadReceiver> = T extends LoadReceiver
  ? Components<Quantity<T["accepts"]>> & {
      readonly target: LoadReceiver<T["id"], T["accepts"]>;
      readonly at: Point<PhysicalFrame<T["id"]>>;
    }
  : never;

export type AppliedLoad<T extends LoadReceiver> = Load<
  Bind<Bind<T, "id">, "accepts">
>;
