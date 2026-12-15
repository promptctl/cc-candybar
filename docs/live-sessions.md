# Live sessions

Watch Candybar respond to a coding agent in two ways. [Run Qwen](https://promptctl.github.io/cc-candybar/main/?recipe=qwen#demo) to fix a broken release check in this tab. [Connect Claude Code](https://promptctl.github.io/cc-candybar/main/?recipe=claude#demo) to follow a session you already have running on your computer.

## Fix a release check with Qwen

A deploy script asked for `r42`. An HTTP probe returned 200, but the server still runs `r41`. The broken template compares the desired release to itself. A green bar can hide a failed rollout.

1. Open **Try Qwen** and select **Old release**. Look at the HTTP result in the bar.
2. Choose **Run Qwen**. The first run downloads roughly 870 MB of model weights, plus the runtime. [WebLLM](https://github.com/mlc-ai/web-llm) runs [Qwen2.5 Coder 1.5B](https://huggingface.co/mlc-ai/Qwen2.5-Coder-1.5B-Instruct-q4f16_1-MLC) on your GPU. Browser caching can make later runs faster.
3. Watch the tool calls, token counts and change to `config.json5`. After a successful run the bar should warn that the server still serves `r41`. Select **Current** to see a matching response, then **No header** to see an unknown release.
4. Choose **Get verified kit**. Unpack the ZIP in a fresh directory. It contains the tested config, the deploy and health plugins, and the selected sample data. The seven checks cover the release rule on fixtures. They tell you nothing about the health of a real server.

The model chooses among three tools. **Read** opens the release condition. **Edit** writes a comparison between a deployment field and a probe field. **Test** evaluates the current template with the same Go template library Candybar uses. Each result becomes input for the next decision. The model has seven calls and can fail. Give it a hint and try again, or inspect the [working release recipe](https://promptctl.github.io/cc-candybar/main/?recipe=rollout#demo).

The model and tools run locally in a worker. You need WebGPU with half-precision shader support, available GPU memory and access to the model downloads. No API key is required. Stop terminates the worker. Running again starts from the broken sample. Your hint and edits stay in the tab. The model can change only that comparison in the example.

## Put the check to work

Set `env` and `release` in `plugins/deploy/deploy.json` from your deployment process. Configure your health endpoint to return its running version in the `X-Release-ID` header. From the unpacked directory, run the probe with your environment and endpoint.

```bash
node plugins/health/probe.mjs production https://example.com/health
```

The probe records one response. Run it again after each rollout. A staging response leaves a production check pending. A missing release ID leaves the release unknown. Use [the plugin guide](./segment-authoring.md#a-segment-another-program-ships-plugins) to integrate the files with your existing layout.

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

The [Qwen worker](../site/ui/qwen.worker.ts) runs the [tool loop](../site/repair.ts). The connector reads complete JSONL records and [selects activity fields](../site/activity.ts) before sending them over the loopback socket. Both sources supply the same events to the [browser session](../site/live-session.ts).

Pair every call with its result using the same ID. Two concurrent calls can complete in either order. Start a fresh turn on a prompt and keep tool completion separate from the outcome of a check. Candybar's ordinary activity segment reads this stream and draws the tally. For a persistent integration, see [authoring a feeder](./feeder-authoring.md).
