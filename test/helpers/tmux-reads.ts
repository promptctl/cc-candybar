import type { TmuxReads } from "../../src/daemon/tmux-server-observer";

export const noTmuxReads: TmuxReads = {
  follow: () => {},
  retain: () => () => {},
  name: async () => "",
  managed: async () => "",
};
