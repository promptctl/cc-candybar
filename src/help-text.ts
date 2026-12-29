import {
  DOOR_GLYPH,
  HELP_GLYPH_CLOSED,
  ADD_GLYPH,
  CONFIGURE_GLYPH,
  REMOVE_GLYPH,
} from "./config/glyph-library";
import { NODE_FLAGS } from "./cli-flags";
import { STARTABLE_AGENT_IDS } from "./agents/registry";
import {
  TABS,
  TAB_LABEL,
  settingMenuPath,
  settingsByPlace,
} from "./config/menu-places";
import {
  LANE_NAMES,
  RENDERERS,
  RENDERER_NAMES,
  PAGE_HOST,
  HOST_RENDERERS,
  rendererDescription,
  RENDERER_SETTING,
  rendererOf,
  OFF_STATUSLINE,
  type Renderer,
} from "./config/lanes";
import { SETTINGS } from "./config/setting-projections";

// [LAW:one-source-of-truth] What a session whose agent shows no statusline
// draws on, said from the renderer table's `onStatusline` column.
const ON_STATUSLINE = new Intl.ListFormat("en").format(
  RENDERER_NAMES.filter((name) => RENDERERS[name].onStatusline).map(
    (name) => RENDERERS[name].label,
  ),
);
const STATUSLINE_DRAWN = `${ON_STATUSLINE} draw on the agent's own statusline.
  A session whose agent shows none, as one a feeder relays, draws on the ${RENDERERS[OFF_STATUSLINE].label}.`;
// [LAW:one-source-of-truth] Where the renderer is chosen, as the menu draws it.
const RENDERER_PLACE = `${settingMenuPath(RENDERER_SETTING)} › ${SETTINGS[RENDERER_SETTING].label}`;

// The labels of the tabs the menu's line leads, in order.
const TAB_LABELS = TABS.map((t) => t.label).join(", ");

// The settings list's label column starts two spaces past the longest field.
const FIELD_COLUMN =
  Math.max(...Object.values(SETTINGS).map((s) => s.configKey.length)) + 2;

// [LAW:effects-at-boundaries] Pure data, no I/O — index.ts owns the console.log
// effect. Kept as its own module so the text is importable (and testable) without
// pulling in index.ts's top-level `main()` call.
// [LAW:one-source-of-truth] The door's glyph comes from config/disclosure.ts —
// the same constant the bar's own settings door renders with — so an
// instruction to click it can't drift from what a user actually sees.
// [LAW:one-source-of-truth] THE help corpus, as data. `--help` and the bar's
// own `(?)` disclosures are two RENDERINGS of these arrays, never two copies of
// the sentences: a `(?)` segment's template IS one of these strings, and the
// paragraphs below interpolate the same values. A help sentence typed into a
// segment template — where nothing would ever notice it drifting from the CLI's
// wording — is the defect this shape exists to make unrepresentable.
//
// [LAW:decomposition] One line is one CELL on the bar, so each is a complete
// thought that stands alone and each stays short: `(?)` bodies drop below their
// row, and a body that overflows `term.cols` wraps into more rows than the fact
// it explains is worth. Every line leads with the glyph it explains, so the
// reader matches text to affordance by shape rather than by reading order.
export const EDIT_MODE_HELP = [
  `${ADD_GLYPH} inserts`,
  `${REMOVE_GLYPH} removes`,
  `${CONFIGURE_GLYPH} configures`,
  "↺ resets layout",
] as const;

// The four ways the bar is drawn and what the one that animates Claude Code's
// own statusline needs — the `(?)` beside the renderer in the settings menu,
// and `--help`'s "Renderers". Every choice but the native statusline draws the
// bar faster than Claude Code reruns its statusline (once a second at best),
// from frames the daemon pushes.
const rendererLine = (name: Renderer): string =>
  `${RENDERERS[name].label}: ${rendererDescription(name)}`;
const ATTACH_LINE = `for ${RENDERERS.juiced.label}, start Claude Code with the attach command (cc-candybar --help prints it)`;
export const RENDERER_HELP: readonly string[] = [
  ...HOST_RENDERERS.map(rendererLine),
  ...(PAGE_HOST ? [] : [ATTACH_LINE]),
];

export const HELP_TEXT = `
cc-candybar - Configurable powerline statusline for Claude Code and Antigravity CLI

Usage: cc-candybar [options]

Standalone Commands:
  ${NODE_FLAGS.help.join(", ").padEnd(25)}Show this help
  ${NODE_FLAGS.version.join(", ").padEnd(25)}Print the version of this runtime (cc-candybar <version>)

Debugging:
  CC_CANDYBAR_DEBUG=1      Enable debug logging for troubleshooting

Configuration:
  Layout and segment settings layer the user's ~/.config/cc-candybar/config.json5
  with the workspace project's .cc-candybar.json5 and .cc-candybar.local.json5.
  --config PATH            Use PATH as the user layer. Approved project
                           config and repository plugins still load.
  --config-only PATH       Load only PATH over the bundled base. Installed
                           plugins and definitions listed in PATH still load.
  CC_CANDYBAR_CONFIG names the user layer when neither flag is passed.
  To see the effective merged config:
    cc-candybar config

  Every bar carries a settings menu, whatever your config says — no config
  needed, and writing your own \`root\` cannot delete it. Click
  it on the bar (${DOOR_GLYPH} by default; globals.menuGlyph changes it). Beside
  the settings listed below, its one line holds ◁ back, the tabs
  ${TAB_LABELS}, ✎ arrange (edit mode) and 💾 save, which appears while
  you have unsaved changes and writes them to your config file;
  ${TAB_LABEL.session} holds quick actions and commands, ${TAB_LABEL.presets} the preset and a new preset.
  A change applies to this session at once.
  Where each setting is in the menu: the globals field that sets it in a
  config file, then the control's label.
${settingsByPlace()
  .flatMap(({ path, names }) => [
    `    ${path}`,
    ...names.map(
      (name) =>
        `      ${SETTINGS[name].configKey.padEnd(FIELD_COLUMN)}${SETTINGS[name].label}`,
    ),
  ])
  .join("\n")}
  Anywhere the bar shows ${HELP_GLYPH_CLOSED}, clicking it reveals these same instructions
  in place. In edit mode: ${EDIT_MODE_HELP.join(", ")}.

Renderers (one is chosen in the settings menu's ${RENDERER_PLACE}, by
\`cc-candybar NAME\` in a Claude Code session, or by globals.${RENDERER_SETTING}
in a config file):
${RENDERER_NAMES.map((name) => `  ${name.padEnd(8)}${rendererLine(name)}`).join("\n")}
  ${ATTACH_LINE}, printed below.
  A choice the session cannot use yet is listed with what it needs:
${RENDERER_NAMES.filter((name) => RENDERERS[name].needs !== "")
  .map((name) => `    ${RENDERERS[name].label} needs ${RENDERERS[name].needs}`)
  .join("\n")}
  ${STATUSLINE_DRAWN}

Subcommands:
  ${RENDERER_NAMES.join("|").padEnd(25)}Set the renderer of the Claude Code or Antigravity CLI
                           session this runs in (\`! cndy web\` at its prompt), by
                           writing globals.${RENDERER_SETTING} into that session's own
                           config file, which its bar reads. Works over SSH,
                           where the bar cannot be clicked, and with no
                           daemon running.
  install [--force] [--antigravity]
                           One-shot setup: stages the runtime (native render
                           binary + dist bundle) at a stable path, creates the
                           URL handler app + cc-candybar:// scheme (macOS), and
                           writes the staged entry as the statusLine command of
                           each agent on this machine: ~/.claude/settings.json,
                           and Antigravity CLI's settings.json in its app data
                           directory ($ANTIGRAVITY_APP_DATA_DIR, else
                           ~/.gemini/antigravity-cli) when it is installed.
                           --antigravity configures Antigravity CLI alone. Keeps
                           a customized command, or a statusline switched off,
                           unless --force is set. Configure the bar in its
                           config file.
  install-url-handler      Stage the runtime and create and register the URL
                           handler application (macOS only).
  launch AGENT [DIR]       Start a coding agent (${STARTABLE_AGENT_IDS.join(", ")})
                           in DIR, or here, on this terminal, under the bar: its
                           session is displayed from startup and removed when
                           the agent exits. Exits with the agent's exit status,
                           or 69 when the agent exited successfully but the bar
                           did not track the session.
  url-handle URL           Send a cc-candybar:// link to the daemon as a
                           click. Terminal links use the URL handler app.
  tmux-clicks              Print a tmux mouse binding for plain clicks on
                           Candybar links in the native statusline over SSH.
  ssh-config ALIAS         Print the ~/.ssh/config lines that make a click on
                           this machine's bar reach this machine's daemon when
                           the terminal is on another machine. ALIAS is the
                           Host that machine's ssh config reaches this one by.
  plugin install SOURCE    Install a repository's plugins into
                           $XDG_DATA_HOME/cc-candybar/plugins: SOURCE is a
                           local path, a GitHub slug (owner/repo) or a git URL,
                           and its plugins are the folders under
                           .cc-candybar/plugins/. If any definition is invalid,
                           nothing is installed. Run the command again to update.
  daemon-stats [--json]    Query the running daemon for runtime stats:
                           uptime, RSS, cache hit rates, watcher count,
                           request totals. Does not spawn a daemon.
  record start FILE [--renderer NAME]
  record stop [--renderer NAME]
                           Record one renderer on the running daemon.
                           Stop publishes the recording to FILE. NAME
                           defaults to CC_CANDYBAR_NAME or main.
  replay FILE [--frames]   Verify a recording offline with its renderer
                           build. --frames prints verified frames as JSON
                           lines, up to 32 MiB.
  frames --lane LANE [--config PATH | --config-only PATH]
                           The bar for one session, as published by the daemon:
                           up to 30 frames per second during animation, and
                           immediately in response to a click. One JSON message
                           is written per stdout line. Claude Code statusline
                           JSON is read from stdin (one object per line) and
                           forwarded as the session data, together with any
                           configuration flags. LANE is one of
                           ${LANE_NAMES.join(", ")}:
                           the lane this stream serves, which streams only
                           while the session's renderer is the one that
                           draws through it (${LANE_NAMES.map((lane) => rendererOf(lane)).join(", ")}),
                           chosen in the settings menu's ${RENDERER_PLACE}.
  bar-pane PANE SERVER INSTANCE
                           Draw the bar of the Claude Code session in tmux
                           pane PANE (e.g. %3), whose tmux server has pid
                           SERVER, in this pane, as published by the daemon,
                           while this pane is visible. INSTANCE is the managed
                           instance id the host starts it with. The bar is
                           drawn at PANE's width, so split PANE with -v for a
                           pane under it that fits. Runs while the
                           session's renderer is ${RENDERERS.tmux.label}, chosen
                           in the settings menu's ${RENDERER_PLACE}.

Config tooling:
  schema                   Print the JSON Schema for the config file shape
                           (.cc-candybar.json5). Point an editor's $schema at it
                           for autocomplete + structural validation.
  vars [--json]            Declared variables: source kind, value, last error.
  segments [--json]        Segment templates and their last rendered output.
  config [--json]          The effective merged config. (All three query the
                           running daemon; none spawn one.)

`;
