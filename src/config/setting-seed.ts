import type { Tick } from "../utils/instant.js";
import { seedByCodePoint } from "../utils/seed.js";

// Each setting gets an independent strip, reproducible from the host receipt.
export function settingSeed(received: Tick, key: string): number {
  return seedByCodePoint(Math.round(received * 1000), key);
}
