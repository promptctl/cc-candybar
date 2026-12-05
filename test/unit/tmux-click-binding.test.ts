// The tmux binding `cc-candybar tmux-clicks` prints: a click on any bar link
// reaches `url-handle`, whatever its verb, since the renderer that drew the
// link is the one that reads it.

import { tmuxClickBinding } from "../../src/tmux-click-binding";
import { URL_SCHEME } from "../../src/click/wire";

const binding = tmuxClickBinding(["/usr/bin/node", "/opt/cc candybar#1/index.js"]);

test("forwards a click on a link of the bar's scheme, whatever its verb, to url-handle", () => {
  expect(binding).toContain(`if-shell -F '#{m:${URL_SCHEME}://*,#{mouse_hyperlink}}'`);
  expect(binding).toContain("url-handle #{q:mouse_hyperlink}");
});

test("quotes the CLI's paths for the shell and escapes their hashes for tmux", () => {
  expect(binding).toContain(
    `run-shell -b '/usr/bin/node '\\''/opt/cc candybar##1/index.js'\\'' url-handle #{q:mouse_hyperlink}'`,
  );
});

test("hands any other click to the pane as tmux sends it", () => {
  expect(binding).toContain("} { select-pane -t = ; send-keys -M }");
});
