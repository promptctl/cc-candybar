import { setTimeout as sleep } from "node:timers/promises";
import type { WebSocket } from "ws";
import { findClaudeTranscript } from "../src/agents/claude-code";
import { TRANSCRIPT_LISTING } from "../src/daemon/cache/session-usage-store";
import type { ClaudeProcessIdentity } from "../src/daemon/claude-process";
import { unlessGone } from "../src/utils/claude";
import { diagnosticMessage } from "../src/utils/describe-value";
import { stat, statVersion, TranscriptWindows, type Stamp } from "../src/utils/transcript-fs";
import { CLAUDE_TRANSCRIPT_FORMAT } from "../src/utils/transcript-line";
import { inProcessParser } from "../src/utils/transcript-parser";
import { project, type Packet } from "./activity";

export function sendActivity(peer: WebSocket, message: Packet): Promise<void> {
  return new Promise((ok, fail) =>
    peer.send(JSON.stringify(message), (err) => (err ? fail(err) : ok())),
  );
}

interface ActivityFeed {
  active(): boolean;
  publish(packet: Packet): Promise<void>;
}

// [LAW:no-ambient-temporal-coupling] One cursor per reader. The next window
// waits for the previous send, including during a cold read or compaction.
export async function followTranscript(path: string, feed: ActivityFeed): Promise<void> {
  const windows = new TranscriptWindows(inProcessParser());
  let cursor: { offset: number; ino: number } | undefined;
  let seen: Stamp | undefined;
  while (feed.active()) {
    if (seen && statVersion(path) === seen) {
      await sleep(400);
      continue;
    }
    const read = await windows.read({ path, format: CLAUDE_TRANSCRIPT_FORMAT }, cursor, undefined);
    if (!feed.active()) return;
    if (read.kind !== "ok") {
      throw new Error(read.kind === "failed" ? read.reason : `Transcript is missing at ${path}`);
    }
    const page = read.value;
    const events = project(page.entries);
    const reset = !cursor || page.reset;
    if (reset || events.length || page.dropped) {
      await feed.publish({ type: "events", reset, events, skipped: page.dropped?.lines ?? 0 });
    }
    cursor = { offset: page.start + page.bytes, ino: page.ino };
    seen = page.atEnd ? page.stamp : undefined;
  }
}

export async function followLaunchedClaude(
  dir: string,
  initial: string,
  identity: () => ClaudeProcessIdentity | null,
  peer: WebSocket,
): Promise<void> {
  let conversation = initial;
  let published = initial;
  let processStart: string | undefined;
  let lastIdentityError: string | undefined;
  let reportedFailure = false;
  // [LAW:one-source-of-truth] A PID record can follow /clear after it
  // reports the assigned UUID. That observation identifies this process's lifetime.
  function currentConversation() {
    try {
      const report = identity();
      if (report?.sid === initial) processStart ??= report.start;
      if (report && report.start === processStart) conversation = report.sid;
      lastIdentityError = undefined;
    } catch (error) {
      const message = diagnosticMessage(error);
      if (message !== lastIdentityError) console.error("Claude Code's process record did not read. " + message);
      lastIdentityError = message;
    }
    return conversation;
  }

  // [LAW:effects-at-boundaries] The transcript can arrive after the prompt.
  // Recover a read failure here without interrupting the interactive terminal.
  while (peer.readyState === peer.OPEN) {
    try {
      const id = currentConversation();
      if (id !== published) {
        await sendActivity(peer, { type: "events", reset: true, events: [], skipped: 0 });
        published = id;
      }
      const path = await findClaudeTranscript(dir, id, TRANSCRIPT_LISTING, async file =>
        (await unlessGone(stat(file)))?.isFile() ?? false,
      );
      if (path) {
        await followTranscript(path, {
          active: () => peer.readyState === peer.OPEN && currentConversation() === id,
          publish: async (packet) => {
            await sendActivity(peer, packet);
            reportedFailure = false;
          },
        });
        continue;
      }
    } catch (error) {
      if (peer.readyState !== peer.OPEN) return;
      if (!reportedFailure) {
        console.error(diagnosticMessage(error));
        await sendActivity(peer, { type: "error", message: "Candybar could not read Claude's activity. Retrying…" });
        reportedFailure = true;
      }
    }
    await sleep(800);
  }
}
