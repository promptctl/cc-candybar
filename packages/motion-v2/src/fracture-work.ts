import { damageTap, proposeDamage, type DamageHistory } from "./bond-damage.js";
import type { BondId } from "./bonds.js";
import { inUnit, type Interval, type Quantity } from "./description.js";

export interface FracturePlane {
  readonly strength: Quantity<"N">;
  readonly work: Quantity<"J">;
}
export interface FracturePath {
  readonly bond: BondId;
  readonly plane: FracturePlane;
}
export interface FractureBalance {
  readonly interval: Interval;
  readonly history: DamageHistory;
  readonly spent: Quantity<"J">;
  readonly surplus: Quantity<"J">;
  readonly released: Quantity<"J">;
}

export interface WorkDeposit {
  readonly interval: Interval;
  readonly bond: BondId;
  readonly amount: Quantity<"J">;
  /** Propose once against a particular surviving bond. */
  readonly propose: (history: DamageHistory) => FractureBalance | undefined;
}

function positive(n: number) {
  if (!(n > 0 && Number.isFinite(n)))
    throw RangeError("expected a positive finite material property");
  return n;
}

export function energy(value: number): Quantity<"J"> {
  if (!Number.isFinite(value)) throw RangeError("unrepresentable work");
  return Object.freeze({ unit: "J", value });
}

function thresholds(strength: number, work: number): FracturePlane {
  return Object.freeze({
    strength: Object.freeze({ unit: "N", value: positive(strength) }),
    work: energy(positive(work)),
  });
}

// [LAW:one-source-of-truth] The two exposed walls share one loaded area.
export function fracturePlane(input: {
  readonly width: Quantity<"m">;
  readonly thickness: Quantity<"m">;
  readonly strength: Quantity<"Pa">;
  readonly toughness: Quantity<"J/m²">;
}): FracturePlane {
  const area =
    positive(inUnit("m", input.width)) * positive(inUnit("m", input.thickness));
  return thresholds(
    area * inUnit("Pa", input.strength),
    area * inUnit("J/m²", input.toughness),
  );
}

export function captureFracture({ bond, plane }: FracturePath): FracturePath {
  if (typeof bond !== "symbol") throw TypeError("expected a bond identity");
  return Object.freeze({
    bond,
    plane: thresholds(inUnit("N", plane.strength), inUnit("J", plane.work)),
  });
}

// The same material decision gates native replacement and its receipt.
export function charge(prior: number, amount: Quantity<"J">, limit: number) {
  const damage = prior + amount.value;
  return { damage, opens: damage >= limit };
}

// [LAW:types-are-the-program] The receiver supplies a measured delivery.
// The material author can propose it again on retry, but cannot change
// the delivered amount or nominate the same interval under a new id.
export function deposit(
  { bond, plane }: FracturePath,
  interval: Interval,
  tension: Quantity<"N">,
  amount: Quantity<"J">,
  stored: Quantity<"J">,
): WorkDeposit {
  const tap = damageTap(bond, tension);
  const limit = plane.work.value;
  return Object.freeze({
    bond,
    amount,
    interval,
    propose(before: DamageHistory) {
      const history = proposeDamage(before, tap, (prior) =>
        charge(prior, amount, limit),
      );
      if (!history) return undefined;
      return Object.freeze({
        history,
        interval,
        spent: energy(Math.min(history.damage, limit)),
        surplus: energy(Math.max(0, history.damage - limit)),
        released: history.opened ? stored : energy(0),
      });
    },
  });
}
