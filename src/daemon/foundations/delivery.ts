// [LAW:types-are-the-program] What became of a reply, as its sender tells it
// once: its client took it, or it was lost, and why, which nothing else that
// the reply's event says may explain.
export type Delivery =
  | { readonly taken: true }
  | { readonly taken: false; readonly lost: string };

export const TAKEN: Delivery = { taken: true };

export const lostBecause = (why: string): Delivery => ({
  taken: false,
  lost: why,
});
