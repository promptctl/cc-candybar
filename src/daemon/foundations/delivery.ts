// [LAW:types-are-the-program] What became of a reply, as its sender tells it
// once: its client took it; its client had hung up before it arrived; its
// client's wait had already ended with a TIMEOUT in its place; or the daemon
// could not deliver it (its send failed, or it was never made). A lost reply
// says why, which nothing else that the reply's event says may explain.
export type Delivery =
  | { readonly kind: "taken" }
  | { readonly kind: "hung-up"; readonly lost: string }
  | { readonly kind: "superseded"; readonly lost: string }
  | { readonly kind: "failed"; readonly lost: string };

export type Lost = Exclude<Delivery, { readonly kind: "taken" }>;

export const TAKEN: Delivery = { kind: "taken" };

export const hungUpBefore = (why: string): Lost => ({
  kind: "hung-up",
  lost: why,
});

export const supersededBecause = (why: string): Lost => ({
  kind: "superseded",
  lost: why,
});

export const failedBecause = (why: string): Lost => ({
  kind: "failed",
  lost: why,
});
