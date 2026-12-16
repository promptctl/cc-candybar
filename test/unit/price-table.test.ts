// What the bundled price table prices a model id at: its own entry, another
// spelling of a version it names, or nothing.
import { bundledTable, costOf } from "../../src/daemon/cache/pricing";
import { NO_TOKENS } from "../../src/utils/transcript-types";

const inputPerMillion = (model: string): number | null => {
  const rates = bundledTable().ratesOf(model);
  return rates === null ? null : rates.input;
};

describe("a model id the bundled table prices", () => {
  test.each([
    ["claude-sonnet-4-5-20250929", 3],
    ["us.anthropic.claude-sonnet-4-5-20250929-v1:0", 3],
    ["claude-sonnet-4.5", 3],
    ["anthropic.claude-opus-4-20250514-v1:0", 15],
    ["claude-opus-4-1", 15],
    ["claude-haiku-4-5", 1],
  ])(
    "%s is priced as the version it spells, at $%d per million input",
    (model, rate) => {
      expect(inputPerMillion(model)).toBeCloseTo(rate, 6);
    },
  );

  test.each([
    "claude-opus-4-7",
    "claude-sonnet-4-9",
    "claude-sonnet-5-0",
    "claude-3-5-haiku-20241022",
    "claude-opus-45",
    "gemini-4-neon",
  ])("%s, a model the table names no version of, has no rates", (model) => {
    expect(inputPerMillion(model)).toBeNull();
  });
});

describe("what a message costs", () => {
  test("one of a model the table cannot price has no cost", () => {
    expect(
      costOf(bundledTable(), {
        model: "claude-opus-4-7",
        usage: { ...NO_TOKENS, input_tokens: 10, output_tokens: 1 },
      }),
    ).toBeNull();
  });

  test("one that names no model has no cost", () => {
    expect(
      costOf(bundledTable(), {
        model: null,
        usage: { ...NO_TOKENS, input_tokens: 10, output_tokens: 1 },
      }),
    ).toBeNull();
  });

  test("one that used no tokens costs nothing, whatever its model", () => {
    expect(
      costOf(bundledTable(), {
        model: "gemini-4-neon",
        usage: { ...NO_TOKENS, input_tokens: 0, output_tokens: 0 },
      }),
    ).toBe(0);
  });
});
