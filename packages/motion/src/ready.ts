import { init } from "@dimforge/rapier2d-compat";

// [LAW:no-ambient-temporal-coupling] The first device imports this module.
// Concurrent mounts share initialization, and importing the API alone starts no work.
export const ready = init();
