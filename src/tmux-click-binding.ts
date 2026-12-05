import { URL_SCHEME } from "./click/wire.js";
import { shellWord, singleQuoted } from "./shell-word.js";

// [LAW:single-enforcer] The tmux binding that hands a click on a bar link to
// `url-handle`, for a CLI run as `command`. Every bar link is forwarded,
// whatever its grammar: the daemon checks its tail, and the renderer that drew
// it reads the rest. A click anywhere else goes to the pane as tmux sends it.
// [LAW:effects-at-boundaries] Paths are quoted for the shell and literal
// hashes escaped for tmux's format pass; tmux quotes the live link at click
// time.
export function tmuxClickBinding(command: readonly string[]): string {
  const cli = command
    .map((path) => shellWord(path.replaceAll("#", "##")))
    .join(" ");
  const click = singleQuoted(`${cli} url-handle #{q:mouse_hyperlink}`);
  return (
    `bind-key -T root MouseDown1Pane if-shell -F '#{m:${URL_SCHEME}://*,#{mouse_hyperlink}}' {\n` +
    `  run-shell -b ${click}\n` +
    "} { select-pane -t = ; send-keys -M }\n"
  );
}
