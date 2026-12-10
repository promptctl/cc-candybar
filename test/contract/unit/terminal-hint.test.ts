// brandon-doctor-v62x.2ww: the `terminalEnv` hint — what the host reads of
// the terminal from a session's reported environment.

import { detectTerminalEnv } from "../../../src/terminal-hint";

describe("detectTerminalEnv", () => {
  test("reports each set variable raw and leaves out the unset and the empty", () => {
    expect(detectTerminalEnv({})).toEqual({});
    expect(detectTerminalEnv({ TERM_PROGRAM: "", TERM: "" })).toEqual({});
    expect(detectTerminalEnv({ TERM_PROGRAM: "iTerm.app" })).toEqual({
      TERM_PROGRAM: "iTerm.app",
    });
    expect(
      detectTerminalEnv({ TERM_PROGRAM: "tmux", TERM: "xterm-kitty" }),
    ).toEqual({ TERM_PROGRAM: "tmux", TERM: "xterm-kitty" });
  });

  test("reads only its own vocabulary", () => {
    expect(
      detectTerminalEnv({
        ITERM_PROFILE: "Default",
        TERM_PROGRAM_VERSION: "3.7.2",
        COLORTERM: "truecolor",
      }),
    ).toEqual({ ITERM_PROFILE: "Default", TERM_PROGRAM_VERSION: "3.7.2" });
  });
});
