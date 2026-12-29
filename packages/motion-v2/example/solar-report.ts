// A transfer can carry a value from any domain. Read only the measured force.
export function horizontalNewtons(amount: unknown) {
  if (
    typeof amount === "object" &&
    amount !== null &&
    "x" in amount &&
    typeof amount.x === "object" &&
    amount.x !== null &&
    "unit" in amount.x &&
    amount.x.unit === "N" &&
    "value" in amount.x &&
    typeof amount.x.value === "number"
  )
    return amount.x.value;
  throw Error("missing horizontal force");
}
