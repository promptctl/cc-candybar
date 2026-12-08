// [LAW:types-are-the-program] What became of a reply, as its sender tells it
// once: its client took it, or it was lost, and why, which nothing else that
// the reply's event says may explain, and whether its client had hung up
// first, which the daemon's stats count apart from every other loss.
export type Delivery =
  | { readonly taken: true }
  | { readonly taken: false; readonly lost: string; readonly hungUp: boolean };

export const TAKEN: Delivery = { taken: true };

export const lostBecause = (why: string, hungUp: boolean): Delivery => ({
  taken: false,
  lost: why,
  hungUp,
});
