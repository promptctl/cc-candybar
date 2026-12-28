import type {
  Claim,
  Claimable,
  Identity,
  Outcome,
} from "@promptctl/candymotion";

// Accept two authors' conventions for the piece role. Neither the order
// of the roles nor the presence of other eligibility inputs selects it.
export function piece<W extends symbol>(choice: Claim<W> | undefined) {
  return choice?.endpoints.find(({ role }) => role === "piece" || role === 0)
    ?.endpoint;
}

export function policy<W extends symbol>(
  lookup: (slot: Claimable<W>) => Outcome<Claim<W> | undefined>,
  a: Identity<W>,
  b: Identity<W>,
  ...slots: Array<Claimable<W>>
) {
  return () =>
    slots
      .map((slot) => {
        const selected = lookup(slot);
        if (!selected.accepted) throw Error(selected.cause);
        if (!selected.result) return "-";
        const selectedPiece = piece(selected.result);
        return selectedPiece === a ? "A" : selectedPiece === b ? "B" : "?";
      })
      .join();
}
