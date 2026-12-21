// [LAW:verifiable-goals] A session whose agent shows no statusline (a
// feeder relays its reports and discards what the client prints) declares the
// lane of a renderer it can draw on, whatever the setting prefers, while a
// Claude Code session under the same config keeps the preference.

import { heardRequest } from "../helpers/click";
import { openedSession, PROJECT, rendererOf } from "../helpers/main-renderer";
import { FEEDER_MARKER, MUSE_AGENT_ID } from "../../src/agents/muse";
import type { CheckedRenderRequest } from "../../src/renderer-interface/request-context";

// A report the Muse feeder relays: Claude Code's hook shape, with the feeder
// naming itself and the session's process beside it.
const relayed = (session: string): CheckedRenderRequest => {
  const hookData = {
    hook_event_name: "Status",
    session_id: session,
    transcript_path: `${PROJECT}/transcript.jsonl`,
    cwd: PROJECT,
    model: { id: "muse-wonder-1.0", display_name: "Wonder 1.0" },
    workspace: { current_dir: PROJECT, project_dir: PROJECT, added_dirs: [] },
    [FEEDER_MARKER]: { name: MUSE_AGENT_ID, pid: 4242 },
  };
  return heardRequest(session, PROJECT, { encoding: "frame", hookData });
};

const declaredUnder = async (
  config: string,
  request?: (session: string) => CheckedRenderRequest,
) => {
  const { context, opened } = await openedSession(rendererOf(), config, {
    ...(request !== undefined && { request }),
  });
  return {
    agent: context.sighting.agent,
    lane: opened.subscriptions.lanes[context.sighting.sessionId],
  };
};

describe("the lane a session declares", () => {
  test.each([
    ["no renderer set", "{}"],
    ["the native statusline", '{ globals: { renderer: "native" } }'],
    ["the juiced statusline", '{ globals: { renderer: "juiced" } }'],
    ["the WebKit window", '{ globals: { renderer: "web" } }'],
    ["the tmux pane", '{ globals: { renderer: "tmux" } }'],
  ])("is the tmux pane for a relayed session under %s", async (_, config) => {
    expect(await declaredUnder(config, relayed)).toEqual({
      agent: MUSE_AGENT_ID,
      lane: { lane: "pane" },
    });
  });

  test("is the setting's own for a Claude Code session under the same config", async () => {
    expect(
      (await declaredUnder('{ globals: { renderer: "web" } }')).lane,
    ).toMatchObject({ lane: "window" });
    expect((await declaredUnder("{}")).lane).toEqual({ lane: null });
  });
});
