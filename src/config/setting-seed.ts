import type { Tick } from "../utils/instant.js";

// Each setting gets an independent strip, reproducible from the host receipt.
export function settingSeed(received: Tick, key: string): number {
  let seed = Math.round(received * 1000);
  for (const char of key)
    seed = Math.imul(seed ^ char.codePointAt(0)!, 16777619);
  return seed >>> 0;
}
