// [LAW:verifiable-goals] The bound every recency map forgets by: the oldest
// entries leave until the map holds its bound, each answered for its owner.

import { evictedPast, putNewest } from "../../src/utils/recency";

test("the oldest entries leave until the map holds its bound, answered oldest first", () => {
  const map = new Map([
    ["a", 1],
    ["b", 2],
    ["c", 3],
    ["d", 4],
  ]);
  putNewest(map, "a", 5);
  expect(evictedPast(map, 2)).toEqual(["b", "c"]);
  expect([...map.keys()]).toEqual(["d", "a"]);
});

test("a map within its bound loses nothing", () => {
  const map = new Map([["a", 1]]);
  expect(evictedPast(map, 1)).toEqual([]);
  expect([...map.keys()]).toEqual(["a"]);
});
