# Live sessions

[Open the Qwen demo](https://promptctl.github.io/cc-candybar/main/?recipe=qwen#demo) to fix or build a small project with a local coding agent. [Connect Claude Code](https://promptctl.github.io/cc-candybar/main/?recipe=claude#demo) to follow a session already running on your computer.

## Take the on-call shift

The Qwen demo starts with Candybar’s **WebKit window** renderer in the page, including in Chrome. It draws directly in the reserved rows below the prompt. Open **🍫 → 🎨 look → 📺 renderer** to see the active display or select **juiced statusline**. Juiced streams ANSI into the same xterm as your prompt. The bar shows its animation ceiling of 30 fps. The open picker shows the measured feed rate beside a moving spinner. Actions can trigger an immediate draw. You can operate the service without installing Claude Code, tmux or a window helper.

Choose **🍫 → 🎨 look → 🎰 deal** to spin through themes and segment styles. The **WebKit window transitions** and **juiced statusline transitions** checkboxes control reels and fades independently. Both start on unless you prefer reduced motion. Try **✨ effect → wheel** for continuous color. Color keeps moving between agent messages. Chrome and WebKit sample the same effect on display frames. Switching tabs pauses that work.

Choose a project first. **Box Office** is the on-call shift: doors open in an hour and nobody can get tickets. **Hatchery** is the easy one: name a creature, paint its egg and hatch it. **Ghost Line** is a puzzle: put a midnight train’s stops in the order its clues give, then dispatch it. **Time Loop** is the hardest: finish a story with a second ending and a button that replays it. **Arcade** is a game you describe and play: see [Build a game in the Arcade](#build-a-game-in-the-arcade). Each project has its own checks. Candybar’s **Tests** reading runs them on every save, restart and undo, and the downloaded kit keeps them. Any model can try any project.

**Qwen 3.5 9B** is selected by default. Its first download is about **5.1 GB**. Choose **4B**, **2B** or **0.8B** for a smaller download. Choose **Download Qwen and Launch** to load the selected model. Each model uses a 16,384-token context. If your browser lacks WebGPU support, choose **Explore workspace** to use the site and Candybar without the model.

The terminal opens with the project’s brief and a request waiting at the prompt. Edit it or press Enter. For Box Office it is **“Find out why nobody can buy tickets. Fix it, run the tests and check /health.”** Small models do best with one explicit change to `index.html`. Qwen shows a plan, then chooses one action at a time. It can read the logs, routes and source, run tests, probe the server, edit selected lines or replace the page. Each result goes back to Qwen so it can revise a failed change. It can write only the static `index.html` in this tab.

Try adding a second requirement, such as changing the concert name in both the title and heading. After a save, Qwen compares the edited page with your request and can keep working even when the tests pass. The terminal shows the changed lines for each save.

Use Candybar to check Qwen’s work. Its readings come from the running app, so you can spot a discrepancy even if Qwen’s summary sounds convincing. Open **Activity** for the sequence of calls, then try the link in **Preview** yourself.

The yellow light starts or stops a three-step tutorial. The green light maximizes the website and puts the same terminal over it. In that view, yellow offers a hint and green takes you back. You can also press Escape. Drag a floating window by its handle or minimize it to see what’s underneath.

The floating window opens on **Preview**, a working view of the site served inside this tab. Follow a link, check its address and response code, and use the house icon to return. Select **index.html** to see the read-only source behind `GET /`. Watch a draft arrive as Qwen writes. Only a complete save replaces the file, restarts the service, runs its checks and refreshes the page. Changed lines appear in green.

## Build a game in the Arcade

Choose **Arcade** to describe a small game, play it in the preview and change it one request at a time. A game is a short list of settings: a title, a theme, the hero you move, its controls, the pace, lives, a blaster, a goal to score or survive, and up to four groups of things on the board. Each group has a sprite, a movement, what touching one does (hurt, point or heal) and a count. Type **/help** in the terminal to see every sprite, theme and movement.

Ask for a new game, such as the drafted **“Make a space game where my rocket shoots asteroids and collects stars. Win at 15 points.”**, or for one change, such as **“Make the asteroids faster”**. Qwen reads your request and answers in one call with only the settings that change. Its decoder holds the answer to real changes: each setting at most once and to a value the game doesn't already have, so a small model can't pad its answer by copying the game back. A new game is written whole and playable: a score goal comes only with something that gives points. The game changes only if every line applies and the result is playable, so a change that would leave nothing to score, or an empty board, is refused with its reason and the game stays as it was. Everything you did not ask about stays as it was, and a game that grows costs no more to change. The terminal shows the lines Qwen wrote and the settings that changed. Type **/game** with settings separated by `;`, such as `/game pace 4; lives 5`, to change the game yourself.

Press **Play** in the preview. Arrows or WASD move, Space fires, **P** pauses and **R** restarts. You can also drag on the board to steer. A restart deals the same board again. The download keeps the game: run the kit’s `serve.mjs`, or open its `index.html` straight from disk.

## Compare both renderers in one session

1. Follow **Get tickets** in the preview. Leave the failed request on screen. Ask Qwen to run the tests and explain the failures.
2. While it works, open **🍫 → 🎨 look → 📺 renderer** and choose **juiced statusline**. Watch the WebKit bar break apart. The letters scramble into the same cells Juiced prints in ANSI. The spinner beside the active task and the frame counter in the picker keep updating.
3. Start typing a follow-up. Switch back to **WebKit window** without sending it. A shaded cursor erases the Juiced labels as the WebKit sections land. Your draft, the failed request, test results and usage stay in place. Try **⌖** on Tests to see the code behind the reading.
4. Slow the switch with **Switch** in the terminal title bar. Choose **½×** or **¼×** before or during the change, then **1×** to return to normal. The same control follows the terminal over the website when you click the green light. Only the transition slows down. Qwen and the project keep running at full speed. For a direct switch, turn off either renderer’s transitions or enable reduced motion on your device.
5. At **¼×**, try a label as soon as it settles. Tab to it, hover over it or use **⌖** to inspect it while the neighboring letters are still moving. The prompt stays live. In WebKit, watch **/health** flash and nudge the labels beside it when it recovers from 503 to 200. Another successful check leaves them still.
6. To compare color motion without waiting for the model, choose **look → effect → wheel**. Switch back and forth in the renderer picker. Each renderer has its own speed setting. A new visit starts in WebKit.

To change the effect, use **🍫 → 🎨 look → switch** and choose **Shatter & Assemble** or **Off**. Open **startup** to preview the terminal entrances. [Try the settings and a clickable recovery](interaction-authoring.md#choose-an-entrance-and-a-switch).

## Replay a moment

Open the [motion playground](https://promptctl.github.io/cc-candybar/main/motion.html). It starts paused, including with Reduce Motion. Pick a layout or paste a Candybar configuration into **JSON5**, then set the theme and column count. The playground fits each renderer to the sample session at 27 seconds. It has the guide’s example plugins and data. On a phone, scroll sideways inside the preview to follow a wide bar.

1. Choose **WebKit → ANSI** or **ANSI → WebKit**, then **¼×**, **½×** or **1×** and **Play**. **Loop** repeats the same event. Changing speed preserves the playhead. The time display always measures animation time.
2. Pause or drag the playhead. With the slider focused, use ← and → for one millisecond, Home for the first frame and End for the last. Select a section to jump to its impact. The tracks show overlap and gaps. Contacts and mean heat describe particles still visible at that instant.
3. Try **Kick swarm** at 320 ms on the initial switch. Scrub forward through the landing, then back. The kick follows the same swarm at the recorded instant. **Clear kick** restores the original flight. **Shuffle** picks a new seed.
4. Use **Copy moment link** to reopen a paused frame. The link includes the configuration in its fragment, so share it only with people who should see the file. It records the Candybar version, fitted bar identifier, columns, event, seed, speed, playhead and any kick time. A warning means the version or fit differs. Compare the font and readings before comparing collisions.

For a new entrance, choose **ANSI startup**, **Forward** and **Type In**. Change just **Glyphs** at a moving frame to compare the paint on the same schedule. **Copy config** keeps the named choices in JSON5. Try that file in a fresh playground with **Live bar** to operate the controls, or load it in Candybar and start a new session with Juiced or Tmux Pane. The live session has its own clock and menu state.

**ANSI .cast** downloads the shared terminal entrance at the selected speed, even when a switch is on screen. Run `asciinema play <filename>.cast` in a terminal at least as wide as the selected column count. The recording contains the displayed ANSI text and colors. Actions stay in the live bar.

## Operate the project from Candybar

Candybar runs just below the prompt in the [xterm.js](https://xtermjs.org/) terminal. Select a reading by mouse, touch or Tab and Enter. A recipe can also bind hover, middle or right clicks, and Ctrl, Alt or Shift combinations. A press acts on the control it began on: if the bar replaces that control before you let go, such as ■ Stop becoming ↶ Undo, nothing runs, and you choose the action again. Inspect takes over selection until you leave it. Evidence appears above your prompt without disturbing your draft. Qwen can use recent project results in your next request. The controls also work while Qwen is busy or unavailable.

| Reading | What opens |
|---|---|
| Server | Recent requests and routes. Consecutive identical responses to the same request share a line with a count, so background probes leave room for other traffic. A running process offers Restart and Stop server, even if health is 503. A stopped or failed process offers Start server. |
| Boot | The startup log. Boot shows warning and error counts when present, or **Clean** after a successful start with neither. Each start replaces the log and begins a new probe history. |
| /health | A new request with its status and body, or an offline message. It counts once alongside the automatic probes. |
| Tests | The last individual results. Select **Run tests** in the expanded reading for a fresh run against the saved file. |
| Activity | Select the reading to see the sequence of tools and the latest result. A check marks a returned call, even when tests fail. **Stop Qwen** ends the whole turn and discards an unfinished draft. Completed saves stay in place. |
| Undo index.html | Restore the previous saved file after an edit. This consumes the undo and keeps your conversation, usage and Candybar settings. |
| Tokens or Context | The latest reported model input against capacity and the session totals for input and output. Opening this explanation uses no tokens. |

Planning, choosing an action, writing an edit and replying each use a separate model call. Each reported call adds its input and output to the total, including rejected edits. The context reading shows the latest input. An interrupted call with no report adds nothing. After 12 actions, or when an action gets the same result as the one before it, the harness says why it stopped and asks Qwen for a final summary. Review the latest results in Candybar and send a follow-up to continue.

## Use the terminal

Launching starts the download without sending a prompt. The terminal title and Candybar show your model. Once the toolbar says **Qwen ready**, type in the terminal at the bottom and press Enter. [WebLLM](https://webllm.mlc.ai/models/) runs the model locally in a worker with no API key. It needs WebGPU with half-precision shader support and enough GPU memory. If the GPU runs out, the terminal says Qwen lost its GPU device. Send a message to retry, or choose another model. A smaller model needs less GPU memory. Start with **0.8B** for the smallest download.

| Input | Action |
|---|---|
| A message and Enter | Give Qwen a task or ask a question |
| `/edit` followed by a request | Start the turn with a change to the open file |
| `/source` | Print the saved file in the terminal |
| `/help` | Show available inputs |
| `Shift+Enter` | Add a line to your draft |
| `Ctrl+C` | Stop Qwen while it loads or works, or clear the draft when it is idle |

You can type your next message while Qwen loads or works. Press Enter after it finishes to send it. Commands such as `/help` and `/source` run right away. When Qwen is idle, use the selector in the terminal title bar to switch models. Your project, conversation and session usage stay in place. The red **Reset workspace** light stops Qwen, resets the project and conversation, and reopens the model picker. Use **Get service kit** below the workspace to keep a copy of your changes before resetting.

## Inspect a reading and take it home

Choose **⌖** at the right of the toolbar. Hover or tab through the workspace to see names, then select a segment for details below the terminal. The picker shows its live value, placement, template, inputs and actions. Expand the dependencies to see settings, helpers and variables. A plugin reading also includes its definition and current JSON. The same picker explains the prompt, homepage, source pane and stoplights without activating them. Press Escape to exit.

Choose **Copy row config** for a self-contained placement. Controls that depend on a larger layout offer the whole configuration. Start with a fresh config or merge the placement and its definitions into your layout. Download the kit for any supporting plugin files.

### Reuse a moving reading

Select **/health** to see what moves it: the `health` signal, the edge from `running/503` to `running/200`, and the effects bound to that edge. Copy its row and choose **Get service kit**. In a fresh project, keep the copied config beside the kit's `plugins/` folder. Then the reading moves on your service's data, with no Qwen and no page script. Here is the smallest bar that does the same.

```json5
{
  plugins: ["./plugins/service/plugin.json5"],
  segments: {
    uptime: {
      template: '{{ with .plugins.service.data }}{{ webSignal "health" (printf "%v/%v" .state .status) "running/503" "running/200" "flash" "recoil" "reflection" }}/health {{ .status }}{{ end }}',
    },
  },
  root: { h: ["uptime"] },
}
```

Write the failing state to `plugins/service/service.json`. The first value Candybar observes is a baseline, so the bar stays still.

```json
{ "state": "running", "status": 503 }
```

Then write the recovery. In WebKit, **/health** flashes, recoils and lights its neighbors. Juiced and Tmux Pane briefly light the changed reading and keep its label on screen. Writing 200 again changes nothing.

```json
{ "state": "running", "status": 200 }
```

### Give a reading a live meter

Here is the context meter in the service kit. Use it inside a segment that has a positive capacity.

```json5
{
  when: '{{ gt .context.maxTokens 0 }}',
  template: '{{ webMeter .context.totalTokens .context.maxTokens }}Context {{ .context.totalTokens }}/{{ .context.maxTokens }}',
}
```

`webMeter value capacity` fills up to the observed fraction. Qwen uses the same helper with the worker’s loading fraction and a capacity of 1. The edge holds when loading stalls. For work with no known total use `{{ webFlow .beat }}` while busy. Change the numeric beat on output to brighten the band. Stream chunks do not count as tokens. Only completed usage reports change the totals.

WebKit draws the light across a fitted segment and behind its text, so a reading keeps its contrast in any palette, even where a stalled meter's edge or a reduced-motion band rests on it. The browser motion layer sends CSS `oklch()` colors to a Display P3 canvas where supported. The terminal receives RGB at its configured color depth. Keep the text alongside the effects so a still frame tells the same story.

### Animate an ANSI statusline

This segment expects a service plugin that reports a label, a busy flag and an optional loading fraction between 0 and 1. The gauge shows measured progress. The spinner runs only during work without a known total on a pushed terminal. Both keep a fixed number of columns as the values change.

```json5
{
  template: '{{ $ansi := and (eq .drawing.by "feed") (ne .drawing.surface "window") }}{{ $move := and $ansi .transitions.effective }}{{ with .plugins.service.data.agent }}{{ if and $ansi (hasKey . "fraction") }}{{ gauge .fraction 1 8 "█" "░" }} {{ else if and $move .busy }}{{ rendererSpinner }} {{ end }}{{ .label }}{{ end }}',
}
```

Use `globals.webTransitions`, `globals.juicedTransitions` or `globals.tmuxTransitions` to control the brief change of background when a `webSignal` value changes or a new `webTrace` call returns. The same templates work in Juiced and the tmux pane. Use the result as the signal value, leaving the sample count in the text. A second 503 then updates the count quietly. Choose **⌖** and select Qwen’s activity to copy the full template with its Stop and Undo actions.

### Trace a tool result

Ask Qwen to run the tests. When the result arrives the activity segment sends a pulse to Tests. The return is red for failure, green for success, amber for warnings and violet for a neutral return such as a saved file. The label and transcript update immediately. Select the activity segment for the actual output. Manual clicks and periodic probes have no Qwen call ID.

A plugin can pair `{{ webSignal "tests" (printf "%v/%v" .passed .failed) }}` at the destination with `{{ webTrace .id "tests" .result }}` in the calling segment. Give each completed call a unique ID and one of `pass`, `fail`, `warn` or `returned`. Keep that result in the label too. The trace needs both segments in view and is suppressed under reduced motion.

### Show what changed

The service plugin watches process state, boot warning and error counts, test counts and health status independently. On a changed `webSignal` value a brief sweep reveals the new color. Try stopping the server and starting it again. Then compare the next two health probes. More samples of the same failure leave the bar still. A saved file can fix the route while leaving a missing heading and a degraded health check.

1. Load the [deployment layout](../examples/plugin-deploy.json5) with its [deploy plugin](../examples/plugins/deploy/plugin.json5). Write `{"env":"production","state":"failing","release":"r62"}` to `plugins/deploy/deploy.json`. Change the state to `healthy`, then change just the release. Only the recovery gets the flash, recoil and reflected light. The environment is part of the signal name, so switching to staging starts a new baseline.
2. In a fresh session, load the [service layout](../examples/plugin-service.json5) with its [service plugin](../examples/plugins/service/plugin.json5). The health reading uses the same three effects when a running service goes from 503 to 200. A second 200 updates the probe count quietly. To change only the effect, keep the two states in the health template and replace the final three arguments with `"recoil"`.

## Use the monitor in a real terminal

Choose **Get service kit** to download the saved site, [monitor layout](../examples/plugin-service.json5), [plugin](../examples/plugins/service/plugin.json5), [control client](../examples/plugins/service/control.mjs) and [Node host](../examples/plugins/service/serve.mjs). The kit starts offline. It contains the saved file even if an edit is streaming. Your conversation, model and draft stay in the browser.

1. [Install Candybar](../README.md) with click support. Unzip the kit into an empty directory. Keep `config.json5` beside `plugins/`.
2. Put those two items in `~/.config/cc-candybar/` or your XDG Candybar config directory. If you have a config, merge the plugin path, segments and rows with yours before using it.
3. From that directory run the following with Node.js 20.19 or newer. Keep this terminal visible for evidence from clicks.

```bash
node plugins/service/serve.mjs
```

4. Open the printed loopback URL and start your coding agent in a second terminal. Use the bar's usual click gesture, such as Cmd-click in a configured macOS terminal. Open **Boot**, then **Tests**. The first terminal prints the same evidence you saw in the browser.
5. Edit `plugins/service/index.html` locally. Select **Server** and **Restart** to load your save and run checks. `project.json` names the project whose checks run, and [projects.mjs](../examples/plugins/service/projects.mjs) defines each one. Stop server leaves the supervisor available for the next start. Ctrl+C in the supervisor terminal ends the monitor.

### How the actions work

The [app](../examples/plugins/service/app.mjs) owns the readings and the project operations. The plugin reads `service.json` and declares named [run actions](./interaction-authoring.md). For example, the startup template uses `action "self.logs"`. In a terminal, that runs `node control.mjs logs` in the plugin directory. The client sends the operation to the supervisor over a local socket. The supervisor prints the log and updates the snapshot. HTTP serves the project pages and health endpoint.

In the browser the guide binds the same action name, `plugins.service.logs`, to the open project. It writes the result to xterm. Browser buttons never execute a command on your machine. Qwen activity, interruption, undo and the usage explanation come from the browser session. The installed bar gets its model, activity and usage from your agent.

For your own project, publish the [readings](../examples/plugins/service/service.json) and replace the control program with your commands. Keep the counter lifetime tied to the process and update the snapshot after each action. See [authoring a plugin](./segment-authoring.md#a-segment-another-program-ships-plugins).

## Follow a local Claude Code session

1. Start Claude Code and send a prompt so it has a transcript.
2. Choose **Connect Claude** in the guide and download `candybar-connect.cjs`. You need Node.js 20.19 or newer. The file includes the viewer and its dependencies. You can [read the connector source](../site/connector.ts) first.
3. From the download directory, run the command below. Pick a session by number. You can also pass its ID, a unique ID prefix or a path ending in `.jsonl`.

```bash
node candybar-connect.cjs
```

4. Open the printed `http://127.0.0.1` address and choose **Connect**. Work in Claude Code as usual. A tool appears while it is in flight and moves to the completed tally when Claude receives its result. A check mark on a tool means it returned, even if the command failed.
5. Choose **Disconnect** to leave the last reading visible. Reconnect to read the selected session again. Use Ctrl+C in the connector terminal to stop the viewer. Run the command again to choose a different session.

The connector follows one [Claude Code transcript](https://code.claude.com/docs/en/how-claude-code-works) under `~/.claude/projects` or your configured `CLAUDE_CONFIG_DIR`. If the session is missing, check which directory Claude uses, or give the connector the file path. Sessions with transcript persistence disabled have no file to follow.

The viewer is read-only. The socket carries model and usage information, timing, turn boundaries, tool names and IDs that associate responses and tool results. Prompt text, tool arguments, output, file contents and task descriptions stay out of the stream. The local page displays a layout based on the [recorded fields](../examples/recipes/claude.json5). It cannot send keystrokes, change Claude settings or establish current rate limits from a transcript. The hosted guide never connects to your machine.

## Trace a tool from call to cell

The [Qwen worker](../site/ui/qwen.worker.ts) runs model inference for the [tool loop](../site/repair.ts). The connector reads complete JSONL records and [selects activity fields](../site/activity.ts) before sending them over the loopback socket. Both sources supply the same events to the [browser session](../site/live-session.ts).

Pair every call with its result using the same ID. Two concurrent calls can complete in either order. Start a fresh turn on a prompt and keep tool completion separate from the outcome of a check. Candybar's ordinary activity segment reads this stream and draws the tally. For a persistent integration, see [authoring a feeder](./feeder-authoring.md).
