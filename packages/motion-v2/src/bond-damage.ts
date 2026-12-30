import type { BondId } from "./bonds.js";
import { inUnit, type Quantity } from "./description.js";
import { observeRejectedPromise } from "./operation.js";

declare const nomination: unique symbol;
type TapId = symbol & { readonly [nomination]: "tap" };
const spent = Symbol.for("@promptctl/candymotion/bond-taps");

export interface DamageTap {
  readonly id: TapId;
  readonly bond: BondId;
  readonly load: Quantity<"N">;
}

export interface DamageHistory {
  readonly bond: BondId;
  readonly damage: number;
  readonly opened: boolean;
  readonly [spent]: readonly TapId[];
}

export type DamageLaw = (
  current: number,
  load: Quantity<"N">,
) => { readonly damage: number; readonly opens: boolean };

const unused: readonly TapId[] = Object.freeze([]);

export function damageHistory(bond: BondId): DamageHistory {
  if (typeof bond !== "symbol") throw TypeError("expected a bond identity");
  return Object.freeze({ bond, damage: 0, opened: false, [spent]: unused });
}

function measuredLoad(load: Quantity<"N">): Quantity<"N"> {
  return Object.freeze({ unit: "N", value: inUnit("N", load) });
}

/** Nominate one authored load, with a fresh identity even for equal loads. */
export function damageTap(bond: BondId, load: Quantity<"N">): DamageTap {
  if (typeof bond !== "symbol") throw TypeError("expected a bond identity");
  return Object.freeze({
    id: Symbol("damage tap") as TapId,
    bond,
    load: measuredLoad(load),
  });
}

/** Calculate the candidate history. The author confirms the actual delivery. */
export function proposeDamage(
  history: DamageHistory,
  tap: DamageTap,
  law: DamageLaw,
): DamageHistory | undefined {
  const bond = history.bond;
  if (tap.bond !== bond) throw RangeError("tap belongs to a different bond");
  if (history.opened) return undefined;
  const used = history[spent];
  const id = tap.id;
  if (used.includes(id)) return undefined;
  const prior = history.damage;
  if (!Number.isFinite(prior)) throw RangeError("invalid prior damage");
  const nominated = Object.freeze([...used, id]);
  const decided = law(prior, measuredLoad(tap.load));
  const { damage, opens } = decided ?? {};
  if (
    !Number.isFinite(damage) ||
    damage < prior ||
    typeof opens !== "boolean"
  ) {
    observeRejectedPromise(decided);
    throw RangeError(
      "expected finite cumulative damage and one opening decision",
    );
  }
  return Object.freeze({
    bond,
    damage,
    opened: opens,
    [spent]: nominated,
  });
}
