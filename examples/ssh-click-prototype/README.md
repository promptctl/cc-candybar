# Plain clicks on the native Claude Code statusline over SSH

This isolated prototype opens the real Candybar menu when a user types `claude` in a fresh SSH login and left-clicks 🍫. The code and its dependencies live on the SSH host. The tested host ran macOS, zsh, Node 26, and Claude Code 2.1.299. Use a checkout with its matching built `dist` and an already working Candybar statusline.

## Reproduce without installing into your account

In the repository, run `pnpm build` if the checkout has not been built, then `(cd examples/ssh-click-prototype && npm ci --workspaces=false)`. From a directory Claude already trusts, run the smoke script by absolute path:

```sh
node /path/to/examples/ssh-click-prototype/smoke.cjs this-host off
node /path/to/examples/ssh-click-prototype/smoke.cjs this-host on
```

Use an SSH name for **the machine the test is running on**. An optional last argument routes through a second SSH machine first. The test requires existing noninteractive SSH authentication and known host keys. Forwarding is disabled on each hop. Set `CANDY_TEST_LOG` if the daemon log is outside its default location. The fixture sets its own zsh startup directory and Candybar renderer settings, opens real Claude, types an unsubmitted test string, resizes the terminal, sends mouse reports, verifies the menu and session-specific daemon log, then exits. A normal run removes the disposable profile. It never needs a model response.

## Try in a real login

Once the dependencies and private stage are prepared, `node examples/ssh-click-prototype/install-zsh.cjs install` adds a marked entry to your **host** `.zshrc` (under `ZDOTDIR` when set). Start a new SSH login outside tmux and run `claude` in the usual way. The laptop terminal must send SGR mouse reports. Use `node examples/ssh-click-prototype/install-zsh.cjs remove` to remove the entry. Keep the checkout in place while installed. The default Candybar installer does not include this experiment.

## What it proves

The ordinary frame contains a signed OSC 8 menu action. In the tested Claude version, the terminal screen retained the glyph and styling but lost the hyperlink. A private copy of Statusline B's existing frame adapter records the signed menu action and puts an indexed foreground and italic attribute on the emoji. The lookup uses the current terminal grid (including the second cell of a wide emoji) after Claude lays it out. An unmodified press and release on that cell invokes Candybar's existing host-side `url-handle`. Moving away during the press forwards the gesture to Claude. Both polled and animated frames go through the same decorator. The prototype only recognizes the 🍫 menu opener.

The prototype uses a host PTY and a headless terminal model. It assumes an interactive zsh SSH login, an ordinary `claude` executable on PATH, SGR mouse input already enabled by Claude, 256 colors, and a Unicode 11 cell-width model. It handles bare launches and the test-friendly `--session-id` invocation. Other arguments go directly to the real executable. Shell aliases, other shells, other terminal widths/emoji conventions, bracketed paste with embedded mouse escapes, job control, and reconnect behavior need wider validation before shipping. A palette/italic marker can collide with identically styled terminal content. A release needs an unambiguous region for every menu action before users can select a renderer entirely by clicking.
