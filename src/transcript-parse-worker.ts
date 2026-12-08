// The parse worker: a thread of the daemon's process that turns each window's
// bytes into its parsed lines, so the host's event loop never parses a
// transcript. It loads only the line parse (the bundle embeds this graph
// alone), and answers every request it is posted, in order.

import { parentPort } from "node:worker_threads";
import {
  parseLines,
  type ParseReply,
  type ParseRequest,
} from "./utils/transcript-window";

const port = parentPort;
// [LAW:no-silent-failure] Loaded anywhere but in a worker, it has no one to
// answer.
if (port === null)
  throw new Error("the transcript parse worker runs only as a worker thread");

port.on("message", ({ id, bytes }: ParseRequest) => {
  let reply: ParseReply;
  try {
    reply = { id, kind: "parsed", parsed: parseLines(bytes) };
  } catch (thrown) {
    reply = {
      id,
      kind: "threw",
      reason: thrown instanceof Error ? thrown.message : String(thrown),
    };
  }
  port.postMessage(reply);
});
