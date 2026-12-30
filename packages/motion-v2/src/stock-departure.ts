import type { Interval } from "./description.js";
import { captureLaunch } from "./flight.js";
import { StockBirth, type StockRecipient } from "./grain-stock.js";
import {
  rotated,
  rotation,
  velocityAtOffset,
  worldPoint,
} from "./placement.js";
import type { BodyId } from "./roster.js";
import type { Pose } from "./rigid.js";

const issued = Symbol.for("@promptctl/candymotion/stock-departure");
export const departingStock = Symbol.for(
  "@promptctl/candymotion/departing-stock",
);

export interface GrainLayout {
  readonly numbers: readonly [number, number];
  readonly axis: readonly [number, number];
}

export interface StockOffer {
  readonly interval: Interval;
  readonly pose: Pose<BodyId>;
  readonly births: readonly [StockBirth, StockBirth];
}

export class StockDeparture {
  readonly #issued = true;
  private get [issued]() {
    return this.#issued;
  }
  static is(value: object): value is StockDeparture {
    return issued in value && value[issued] === true;
  }
  readonly donor: BodyId;
  readonly #numbers: readonly [number, number];
  readonly #axis: readonly [number, number];

  constructor(
    pose: Pose<BodyId>,
    readonly recipient: StockRecipient,
    { numbers, axis }: GrainLayout,
  ) {
    const [first, second] = numbers;
    if (
      !Number.isSafeInteger(first) ||
      !Number.isSafeInteger(second) ||
      first === second
    )
      throw RangeError("expected two distinct grain numbers");
    const [x, y] = axis;
    const scale = Math.max(Math.abs(x), Math.abs(y));
    if (!Number.isFinite(x) || !Number.isFinite(y) || !scale)
      throw RangeError("expected separated points along a finite local axis");
    const u = x / scale;
    const v = y / scale;
    const size = Math.hypot(u, v);
    this.donor = pose.id;
    this.#numbers = Object.freeze([first, second]);
    this.#axis = Object.freeze([u / size, v / size]);
    this.launches(pose);
    Object.freeze(this);
  }

  validate(pose: Pose<BodyId>) {
    if (pose.id !== this.donor || !pose.mass)
      throw RangeError("expected the selected moving stock");
    if (pose.mass.mass / 2 !== this.recipient.kilograms)
      throw RangeError(
        "recipient mass does not account for the selected stock",
      );
    return pose.mass;
  }

  private launches(pose: Pose<BodyId>) {
    const { mass, inertia, centre } = this.validate(pose);
    // Opposed equal shares retain the donor's measured central inertia.
    const radius = Math.sqrt(inertia / mass);
    const [dx, dy] = this.#axis;
    const origin = worldPoint(pose, centre);
    const offset = rotated(
      { x: dx * radius, y: dy * radius },
      rotation(pose.angle),
    );
    const launch = (number: number, side: number) => {
      const arm = { x: side * offset.x, y: side * offset.y };
      const at = {
        frame: "world" as const,
        x: origin.x + arm.x,
        y: origin.y + arm.y,
      };
      const error = Math.hypot(
        at.x - origin.x - arm.x,
        at.y - origin.y - arm.y,
      );
      // A world position must retain its arm at the native mass precision.
      // Distinct rounded points can still lose part of the donor's moment.
      if (Math.fround(1 + error / radius) !== 1)
        throw RangeError("grain offsets exceed world position precision");
      return captureLaunch({
        number,
        at,
        velocity: velocityAtOffset(pose, arm),
      });
    };
    return [launch(this.#numbers[0], -1), launch(this.#numbers[1], 1)] as const;
  }

  offer(pose: Pose<BodyId>, interval: Interval): StockOffer {
    const [first, second] = this.launches(pose);
    const births = Object.freeze([
      new StockBirth(this.recipient, interval, first),
      new StockBirth(this.recipient, interval, second),
    ] as const);
    return Object.freeze({ interval, pose, births });
  }
}
