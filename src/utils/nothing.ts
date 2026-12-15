// [LAW:no-defensive-null-guards] The callback that does nothing: what cancels
// a timer not yet armed, or settles a reply that owes no one anything, so each
// is called the same way whatever it holds. It imports nothing, so the page
// bundle loads it as the daemon does.
export const nothing = (): void => {};
