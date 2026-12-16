// What a message is counted and priced as, from the line that states it: the
// tokens every sum takes (tokenCounts) and what a table prices them at
// (costOf), for each way a transcript spells a usage and a model.

import {
  bundledTable,
  costOf,
  PriceTable,
  tokenCounts,
} from "../../src/daemon/cache/pricing";
import {
  CLAUDE_TRANSCRIPT_FORMAT,
  lineOf,
} from "../../src/utils/transcript-line";

// An assistant record written raw: these lines leave out, or misspell, fields
// the tests' record writer always writes.
function messageOf(fields: Record<string, unknown>) {
  const read = lineOf(
    JSON.stringify({
      type: "assistant",
      timestamp: "2026-12-07T10:00:00.000Z",
      message: { id: "m", role: "assistant", ...fields },
    }),
    CLAUDE_TRANSCRIPT_FORMAT,
  );
  if (read.kind !== "entry")
    throw new Error(`line not read: ${JSON.stringify(read)}`);
  return read.entry.message;
}

// Priced by the bundled table at $3 per million input, $0.30 per million
// cache read.
const SONNET = "claude-sonnet-4-5";
const NO_TOKENS_USED = { input: 0, output: 0, cacheCreation: 0, cacheRead: 0 };

describe("the tokens a message is counted for", () => {
  test("a usage that leaves counts out is counted and priced for the ones it states", () => {
    const message = messageOf({
      model: SONNET,
      usage: { input_tokens: 1_000_000, cache_read_input_tokens: 2_000_000 },
    });
    expect(tokenCounts(message.usage)).toEqual({
      input: 1_000_000,
      output: 0,
      cacheCreation: 0,
      cacheRead: 2_000_000,
    });
    expect(costOf(bundledTable(), message)).toBeCloseTo(3.6, 6);
  });

  test.each([
    ["no usage", {}],
    ["a null usage", { usage: null }],
    ["a usage that states no count", { usage: { service_tier: "standard" } }],
  ])("a message with %s is counted for no tokens and costs nothing", (_name, fields) => {
    const message = messageOf({ model: SONNET, ...fields });
    expect(tokenCounts(message.usage)).toEqual(NO_TOKENS_USED);
    expect(costOf(bundledTable(), message)).toBe(0);
  });
});

describe("the price of a message that used tokens, by the model it names", () => {
  const used = { usage: { input_tokens: 1_000_000 } };
  // A table that names the empty string, so a message priced under that name
  // would show it.
  const namingEmpty = new PriceTable(
    new Map([["", { input: 3, output: 15, cache_write_5m: 3.75, cache_read: 0.3 }]]),
  );

  test.each([
    ["no model", {}],
    ["a null model", { model: null }],
    ["a model that is no text", { model: 45 }],
  ])("one with %s names none, and has no price", (_name, fields) => {
    const message = messageOf({ ...used, ...fields });
    expect(costOf(bundledTable(), message)).toBeNull();
    expect(costOf(namingEmpty, message)).toBeNull();
  });

  test("one whose model is the empty string names none: no table is asked for the rates of an empty name", () => {
    expect(costOf(namingEmpty, messageOf({ ...used, model: "" }))).toBeNull();
  });
});
