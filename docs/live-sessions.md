# Live sessions

[Open Afterglow](https://promptctl.github.io/cc-candybar/main/?recipe=qwen#demo) to investigate a ticket with a local coding agent. [Connect Claude Code](https://promptctl.github.io/cc-candybar/main/?recipe=claude#demo) to follow a session already running on your computer.

## Take the on-call shift

Doors open in an hour. Nobody can get tickets. Hover over the dimmed workspace or focus it with Tab. Choose **Download Qwen and Launch** to start the local model. On touchscreens the invitation is already visible. If your browser lacks WebGPU, choose **Explore workspace** to use the site and Candybar without the model.

The yellow light starts or stops a three-step tutorial. The green light maximizes the website and puts the same terminal over it. In that view, yellow offers a hint and green takes you back. You can also press Escape. Drag a floating window by its handle or minimize it to see what’s underneath.

The floating window opens on **Preview**, a working view of the site served inside this tab. Follow a link, check its address and response code, and use the house icon to return. Select **index.html** to see the read-only source behind `GET /`. Watch a draft arrive as Qwen writes. Only a complete save replaces the file, restarts the service, runs its checks and refreshes the page. Changed lines appear in green.

## Operate the project from Candybar

Candybar runs just below the prompt in the [xterm.js](https://xtermjs.org/) terminal. Select a reading by mouse, touch or Tab and Enter. Evidence appears above your prompt without disturbing your draft. Qwen can use recent project results in your next request. The controls also work while Qwen is busy or unavailable.

| Reading | What opens |
|---|---|
| Server | Recent requests and routes. A running process offers Restart and Stop server, even if health is 503. A stopped or failed process offers Start server. |
| Boot | The startup log. Boot shows warning and error counts when present, or **Clean** after a successful start with neither. Each start replaces the log and begins a new probe history. |
| /health | A new request with its status and body, or an offline message. It counts once alongside the automatic probes. |
| Tests | The last individual results. Select **Run tests** in the expanded reading for a fresh run against the saved file. |
| Activity | Qwen’s latest tool, its target and any returned result. A check marks a returned call. Its result may include failing tests. **Stop Qwen** interrupts a busy model and discards an unfinished draft. |
| Undo index.html | Restore the previous saved file after an edit. This consumes the undo and keeps your conversation, usage and Candybar settings. |
| Tokens or Context | The latest reported model input against capacity and the session totals for input and output. Opening this explanation uses no tokens. |

A request can involve one model call to choose a tool and another to answer or edit. Each reported call adds its own input and output to the total, even when the proposed edit is rejected. A call's input may include instructions, recent conversation, source and tool results. The context reading shows just the most recent input. An interrupted call with no report adds nothing.

## Use the terminal

Launching starts the download without sending a request. Once the toolbar says **Qwen ready**, type in the terminal at the bottom and press Enter. [WebLLM](https://github.com/mlc-ai/web-llm) downloads about 870 MB of [Qwen2.5 Coder 1.5B weights](https://huggingface.co/mlc-ai/Qwen2.5-Coder-1.5B-Instruct-q4f16_1-MLC) plus the runtime on first load. It needs WebGPU with half-precision shader support and enough GPU memory. Inference runs locally in a worker with no API key.

| Input | Action |
|---|---|
| A message and Enter | Let Qwen choose a tool or reply |
| `/edit` followed by a request | Ask Qwen to change the open file |
| `/source` | Print the saved file in the terminal |
| `/help` | Show available inputs |
| `Shift+Enter` | Add a line to your draft |
| `Ctrl+C` | Interrupt the model or clear a draft prompt |

The console operates on the sample project. The red light in the workspace stops Qwen and resets the project and conversation. Download your changes before leaving or resetting the session. **Edit Candybar** and **Get service kit** are below the workspace.

## Inspect a reading and take it home

Choose **⌖** at the right of the toolbar. Hover or tab through the workspace to see names, then select a segment for details below the terminal. The picker shows its live value, placement, template, inputs and actions. Expand the dependencies to see settings, helpers and variables. A plugin reading also includes its definition and current JSON. The same picker explains the prompt, homepage, source pane and stoplights without activating them. Press Escape to exit.

Choose **Copy row config** for a self-contained placement. Controls that depend on a larger layout offer the whole configuration. Start with a fresh config or merge the placement and its definitions into your layout. Download the kit for any supporting plugin files.

## Use the monitor in a real terminal

Choose **Get service kit** to download the saved site, [monitor layout](../examples/plugin-service.json5), [plugin](../examples/plugins/service/plugin.json5), [control client](../examples/plugins/service/control.mjs) and [Node host](../examples/plugins/service/serve.mjs). The kit starts offline. It contains the saved file even if an edit is streaming. Your conversation, model and draft stay in the browser.

1. [Install Candybar](../README.md) with click support. Unzip the kit into an empty directory. Keep `config.json5` beside `plugins/`.
2. Put those two items in `~/.config/cc-candybar/` or your XDG Candybar config directory. If you have a config, merge the plugin path, segments and rows with yours before using it.
3. From that directory run the following with Node.js 20.19 or newer. Keep this terminal visible for evidence from clicks.

```bash
node plugins/service/serve.mjs
```

4. Open the printed loopback URL and start your coding agent in a second terminal. Use the bar's usual click gesture, such as Cmd-click in a configured macOS terminal. Open **Boot**, then **Tests**. The first terminal prints the same evidence you saw in the browser.
5. Edit `plugins/service/index.html` locally. Select **Server** and **Restart** to load your save and run checks. Stop server leaves the supervisor available for the next start. Ctrl+C in the supervisor terminal ends the monitor.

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
