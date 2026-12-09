import {
  COMPILE_BYTES,
  ENTRY_BYTES,
  LOAD_BYTES,
  renderCacheBudget,
  SESSIONS_AT_DEFAULT_LIMIT,
  VIEW_BYTES,
} from "../../src/renderer/render-cache";
import { memoryLimitBytes } from "../../src/daemon/limits";
import { byteCountOf } from "../../src/daemon/foundations/memory-limit";

const MB = 1024 * 1024;
// What n sessions on one load and one compile are charged: an entry and a
// view each.
const sessions = (n: number) =>
  n * (ENTRY_BYTES + VIEW_BYTES) + LOAD_BYTES + COMPILE_BYTES;

describe("the render cache's share of the memory limit", () => {
  // A small limit's share is the quarter it has always had.
  test.each([64, 96, 128])(
    "at %i MB the share is a quarter of the limit",
    (limitMb) => {
      expect(renderCacheBudget(byteCountOf(limitMb * MB))).toBe((limitMb * MB) / 4);
    },
  );

  // The raised compile charge reflects the added per-placement controls. Keep
  // the established process reserve: at 160 MB four sessions fit safely.
  test("at 160 MB it holds four sessions", () => {
    expect(renderCacheBudget(byteCountOf(160 * MB))).toBeGreaterThanOrEqual(sessions(4));
  });

  test("at the default limit it holds the sessions it is sized for", () => {
    expect(renderCacheBudget(memoryLimitBytes({}))).toBeGreaterThanOrEqual(
      sessions(SESSIONS_AT_DEFAULT_LIMIT),
    );
  });
});
