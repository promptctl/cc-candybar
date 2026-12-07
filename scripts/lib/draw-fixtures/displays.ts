import type { DisplayFacts } from "../../../src/facts/world-state";

// A session whose displays the host has nothing to say about: no window was
// asked for, or the one asked for draws.
export const NO_DISPLAY_ISSUES: DisplayFacts = { windowIssue: "" };
