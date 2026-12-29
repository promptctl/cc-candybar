// A finite JS number can overflow the solver's precision. Test the value
// the native computation will actually use, including underflow to zero.
export function finite(n: number) {
  if (!Number.isFinite(n)) throw RangeError("expected a finite number");
  const value = Math.fround(n);
  if (!Number.isFinite(value)) throw RangeError("unrepresentable native value");
  return value;
}

export function positive(n: number) {
  const value = finite(n);
  if (value <= 0) throw RangeError("expected positive native value");
  return value;
}

// A dynamic solve integrates with the reciprocals of mass and inertia.
export function inertial(n: number) {
  const value = positive(n);
  positive(1 / value);
  return value;
}
