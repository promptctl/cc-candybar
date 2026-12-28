import type { Tick } from "./description.js";
import type { CycleEdge } from "./order.js";
export type Busy =
  | "continuation in progress"
  | "edit in progress"
  | "calculation in progress"
  | "checking requirements"
  | "delivering observations"
  | "responses in progress"
  | "publication in progress"
  | "provider read in progress";

export interface Fault {
  readonly accepted: false;
  readonly cause: "numerical fault";
  readonly target: object;
  readonly error: unknown;
  readonly revision: number;
  readonly tick: Tick;
}
export type Outcome<T> =
  | Fault
  | {
      readonly accepted: false;
      readonly cause: "continuation unavailable";
      readonly target: object;
      readonly guarantee: string;
      readonly reason: string;
      readonly revision: number;
    }
  | {
      readonly accepted: false;
      readonly cause: "competing writers";
      readonly revision: number;
      readonly target: object;
      readonly owners: readonly [object, object];
    }
  | {
      readonly accepted: false;
      readonly cause: "current dependency cycle";
      readonly revision: number;
      readonly target: object;
      readonly cycle: readonly CycleEdge[];
    }
  | {
      readonly accepted: false;
      readonly cause: "provider refused";
      readonly target: object;
      readonly error: unknown;
      readonly revision: number;
    }
  | { readonly accepted: true; readonly result: T; readonly revision: number }
  | {
      readonly accepted: false;
      readonly target: object;
      readonly cause:
        | "disposed world"
        | "inactive reference"
        | "foreign local"
        | "conflicting writes"
        | "stale calculation"
        | "unrepresentable interval"
        | "repeated response"
        | Busy;
      readonly revision: number;
    }
  | {
      readonly accepted: false;
      readonly target: object;
      readonly role: PropertyKey;
      readonly cause:
        | "missing producer"
        | "slot occupied"
        | "not a slot"
        | "missing role"
        | "missing endpoint"
        | "inactive endpoint"
        | "required endpoint"
        | "incompatible endpoint"
        | "duplicate role";
      readonly revision: number;
    };
