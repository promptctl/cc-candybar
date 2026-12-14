import type { RenderCacheObservers } from "../../src/renderer/render-cache";

// A cache a test does not observe still notifies observers that do nothing.
export const QUIET_OBSERVERS: RenderCacheObservers = {
  onReload: () => {},
  onViewChanged: () => {},
};
