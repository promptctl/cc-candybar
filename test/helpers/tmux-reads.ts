import type { TmuxReads } from "../../src/daemon/tmux-server-observer";

export const noTmuxReads: TmuxReads = {
  retain: () => () => {},
  name: async () => "",
  managed: async () => "",
};
