// [LAW:behavior-not-structure] The one rule for the usable width of a
// statusline row: the raw columns the client measured, less the gutter the
// agent prints each row inset by. The raw width arrives as a hint on the
// wire, so nothing here reads the environment or a stream.

import { applyStatuslineReserve } from "../../src/utils/terminal-width";
import { CLAUDE_CODE_AGENT } from "../../src/agents/claude-code";
import { ANTIGRAVITY_AGENT_DEF } from "../../src/agents/antigravity";

const RESERVE = 2;
const applyClaudeCodeReserve = (cols: number) =>
  applyStatuslineReserve(cols, CLAUDE_CODE_AGENT);

describe("applyStatuslineReserve", () => {
  it("takes no gutter for an agent that draws flush (Antigravity CLI)", () => {
    expect(applyStatuslineReserve(120, ANTIGRAVITY_AGENT_DEF)).toBe(120);
  });

  it("takes the gutter off the raw width", () => {
    expect(applyClaudeCodeReserve(200)).toBe(200 - RESERVE);
    expect(applyClaudeCodeReserve(120)).toBe(120 - RESERVE);
  });

  it("clamps the reserved width to a minimum of 1", () => {
    // A raw width at or below the reserve would go non-positive; the floor
    // keeps it at 1 rather than 0/negative.
    expect(applyClaudeCodeReserve(2)).toBe(1);
    expect(applyClaudeCodeReserve(1)).toBe(1);
    expect(applyClaudeCodeReserve(0)).toBe(1);
  });
});
