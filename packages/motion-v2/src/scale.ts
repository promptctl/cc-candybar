// A time interval and a spatial bin both require a finite positive scale.
export function positive(value: number, quantity: string) {
  if (!Number.isFinite(value) || value <= 0)
    throw RangeError(`Expected a positive finite ${quantity}`);
  return value;
}
