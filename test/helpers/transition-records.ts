import {
  heldRecord,
  readDealTransition as readDeal,
  readTransition as readSession,
} from "../../src/renderer-interface/settings-transition";

// A test reads a stored transition as the daemon holds it, and an unreadable
// one fails the test.
const loud = (_level: string, message: string): never => {
  throw new Error(message);
};
export const readTransition = (raw: string | null) =>
  heldRecord(readSession(raw), loud);
export const readDealTransition = (raw: string | null) =>
  heldRecord(readDeal(raw), loud);
