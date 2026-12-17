// The one reading of a message's token counts every dialect shares
// (src/utils/transcript-types.ts).

import {
  MALFORMED_USAGE,
  tokenCountsOf,
} from "../../src/utils/transcript-types";

const from = (given: Record<string, unknown>) =>
  tokenCountsOf((key) => given[key]);

test("a usage that writes some counts states every count, the rest zero", () => {
  expect(from({ input_tokens: 10, output_tokens: null })).toEqual({
    stated: true,
    input_tokens: 10,
    output_tokens: 0,
    cache_creation_input_tokens: 0,
    cache_read_input_tokens: 0,
  });
});

test("a usage that writes no count states none, and every count of it is zero", () => {
  expect(from({ service_tier: "standard" })).toEqual({
    stated: false,
    input_tokens: 0,
    output_tokens: 0,
    cache_creation_input_tokens: 0,
    cache_read_input_tokens: 0,
  });
});

test("a count that is not a number is malformed", () => {
  expect(from({ input_tokens: "10" })).toBe(MALFORMED_USAGE);
  expect(from({ input_tokens: Infinity })).toBe(MALFORMED_USAGE);
});
