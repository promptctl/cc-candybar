// A launch's mark on its agent's environment: the id candybar gave the launch
// when it started the agent. Every process the agent starts inherits it, its
// statusline client and hooks included, so each of the agent's reports names
// the launch, whichever session it has moved to. So does every other process
// started from inside the agent, a tmux server and its panes included, so the
// mark says only that a report came from under the agent at some point: the
// host counts it for the launch's own agent alone, the launched process or
// one running under it (src/daemon/launched-sessions.ts).

export const LAUNCH_ID_VARIABLE = "CC_CANDYBAR_LAUNCH_ID";

// The launch a session's environment names; absent when no launch started
// its agent.
export const detectLaunchId = (
  env: Readonly<Record<string, string | undefined>>,
): string | undefined => {
  const id = env[LAUNCH_ID_VARIABLE];
  return id === undefined || id === "" ? undefined : id;
};
