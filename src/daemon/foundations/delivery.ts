// [LAW:types-are-the-program] What became of a reply, as its sender tells it
// once: its client took it; its client had hung up before it arrived; or it
// failed on the daemon's side of the socket. A lost reply says why, which
// nothing else that the reply's event says may explain.
export type Delivery =
  | { readonly kind: "taken" }
  | { readonly kind: "hung-up"; readonly lost: string }
  | { readonly kind: "failed"; readonly lost: string };

export type Lost = Exclude<Delivery, { readonly kind: "taken" }>;

export const TAKEN: Delivery = { kind: "taken" };

export const hungUpBefore = (why: string): Lost => ({
  kind: "hung-up",
  lost: why,
});

export const failedBecause = (why: string): Lost => ({
  kind: "failed",
  lost: why,
});
