// [LAW:one-source-of-truth] The file each store keeps in a session's
// directory (src/daemon/session-dirs.ts). A directory holding none of these
// is no session's.
export const SESSION_FILES = {
  // What the session is: the origin of its newest request.
  context: "context.json",
  // The session's settings, as a config layer.
  config: "config.json5",
  // What else the bar holds for it: open menus, held errors and the like.
  state: "state.json",
  // Its undo and redo steps.
  history: "history.json",
  // Its menu visits, which Back steps through.
  navigation: "navigation.json",
  // Its open edit.
  edit: "edit.json",
} as const;
