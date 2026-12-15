// The one reading of a message's token counts every dialect shares
// (src/utils/transcript-types.ts).

import {
  MALFORMED_USAGE,
  tokenCountsOf,
} from "../../src/utils/transcript-types";

const from = (given: Record<string, unknown>) =>
  tokenCountsOf((key) => given[key]);

test("a usage that writes some counts is every count, the rest zero", () => {
  expect(from({ input_tokens: 10, output_tokens: null })).toEqual({
    input_tokens: 10,
    output_tokens: 0,
    cache_creation_input_tokens: 0,
    cache_read_input_tokens: 0,
  });
});

test("a usage that writes no count is none", () => {
  expect(from({ service_tier: "standard" })).toBeUndefined();
});

test("a count that is not a number is malformed", () => {
  expect(from({ input_tokens: "10" })).toBe(MALFORMED_USAGE);
  expect(from({ input_tokens: Infinity })).toBe(MALFORMED_USAGE);
});
