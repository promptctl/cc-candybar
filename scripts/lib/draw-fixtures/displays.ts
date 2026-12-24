import type { DisplayFacts } from "../../../src/facts/world-state";

// A session whose displays the host has nothing to say about: no window was
// asked for, or the one asked for draws, and the host observes every tmux
// server its lane needs.
export const NO_DISPLAY_ISSUES: DisplayFacts = {
  windowIssue: "",
  tmuxIssue: "",
};
