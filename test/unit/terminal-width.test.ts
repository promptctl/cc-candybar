// [LAW:behavior-not-structure] The one rule for the usable width of a
// statusline row: the raw columns the client measured, less the gutter the
// agent prints each row inset by. The raw width arrives as a hint on the
// wire, so nothing here reads the environment or a stream.

import { applyStatuslineReserve } from "../../src/utils/terminal-width";
import { CLAUDE_CODE_AGENT } from "../../src/agents/claude-code";
import { ANTIGRAVITY_AGENT_DEF } from "../../src/agents/antigravity";

const applyClaudeCodeReserve = (cols: number) =>
  applyStatuslineReserve(cols, CLAUDE_CODE_AGENT);

describe("applyStatuslineReserve", () => {
  it("takes no gutter for an agent that draws flush (Antigravity CLI)", () => {
    expect(applyStatuslineReserve(120, ANTIGRAVITY_AGENT_DEF)).toBe(120);
  });

  // Claude Code 2.1.332 insets each row two columns on each side and cuts it
  // at what is left.
  it("takes both of Claude Code's margins off the raw width", () => {
    expect(applyClaudeCodeReserve(200)).toBe(196);
    expect(applyClaudeCodeReserve(120)).toBe(116);
  });

  it("clamps the reserved width to a minimum of 1", () => {
    // A raw width at or below the reserve would go non-positive; the floor
    // keeps it at 1 rather than 0/negative.
    expect(applyClaudeCodeReserve(4)).toBe(1);
    expect(applyClaudeCodeReserve(1)).toBe(1);
    expect(applyClaudeCodeReserve(0)).toBe(1);
  });
});
