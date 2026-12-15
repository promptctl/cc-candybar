# Live sessions

[Open Afterglow](https://promptctl.github.io/cc-candybar/main/?recipe=qwen#demo) to investigate a ticket with a local coding agent. [Connect Claude Code](https://promptctl.github.io/cc-candybar/main/?recipe=claude#demo) to follow a session already running on your computer.

## Take the on-call shift

The box office has left you a message. Try the site in the preview. The terminal on the left is [xterm.js](https://xtermjs.org/) running a project console. You can type requests to Qwen or use the controls to check the site yourself.

The source pane shows the HTML served at `/`. Only Qwen can edit it. As the model writes, the editor follows its draft. The last saved page stays online until the edit completes. A save restarts the app, runs its tests and reloads the homepage. Green lines show what changed. Use `/undo` to restore the previous file.

The server handles requests inside the tab. Candybar monitors it from the moment you open the project. You can investigate with the model idle or unavailable.

| Watch the bar | What it measures |
|---|---|
| Server and boot | Process state and counts of warnings and errors from the last start |
| /health | Latest response and failed probes out of all probes since startup |
| Tests | Checks passing and failing against the saved file |
| Tokens | Qwen's reported input and output tokens across calls in the session |
| Context | Input size for the latest model call and its context capacity |
| Activity | Tools the model called, with a check when a call returned |

A running server can be unhealthy. A completed tool can report failing tests. The monitor reads these outcomes directly from the app.

## Use the terminal

| Input | Action |
|---|---|
| A message | Let Qwen choose how to respond |
| `/edit` followed by a request | Ask Qwen to change the open file |
| `/logs`, `/access` | Read startup messages or recent requests |
| `/routes`, `/source` | Inspect available paths or the saved page |
| `/health`, `/test` | Probe the app or run its checks |
| `/stop`, `/restart` | Stop the server or start it with the saved file |
| `/undo` | Swap the latest edit with the previous version |
| `Ctrl+C` | Interrupt inference or clear a pending command |

The console operates on the sample project. Commands stay inside the browser. Reset starts over with the original files and an empty history. Download your changes before leaving the session.

On the first message, [WebLLM](https://github.com/mlc-ai/web-llm) downloads roughly 870 MB of [Qwen2.5 Coder 1.5B weights](https://huggingface.co/mlc-ai/Qwen2.5-Coder-1.5B-Instruct-q4f16_1-MLC) plus the runtime. You need WebGPU with half-precision shader support and enough GPU memory. Inference runs locally in a worker with no API key. The agent sees the open document and recent conversation. It can make mistakes. Check the running page, logs and tests as you go.

## Use the monitor in a real terminal

Choose **Get service kit** at any point. The ZIP contains your saved site, the [monitor layout](../examples/plugin-service.json5), [service plugin](../examples/plugins/service/plugin.json5), and [Node host](../examples/plugins/service/serve.mjs). Unpack it into an empty directory and run the example with Node.js 20.19 or newer.

```bash
node plugins/service/serve.mjs
```

Open the printed loopback URL to try the same page over HTTP. The server updates `plugins/service/service.json` every two seconds. Ctrl+C stops the server and publishes the stopped state. In another terminal, [install Candybar](../README.md) and use the included config or merge the plugin and segments into your existing layout. Keep the plugin folder beside your config.

To monitor a different service, write your readings in the same [data format](../examples/plugins/service/service.json). Keep the counters for the lifetime of each process. See [authoring a plugin](./segment-authoring.md#a-segment-another-program-ships-plugins) for how to integrate it.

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
