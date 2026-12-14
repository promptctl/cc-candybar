// The parse worker: a thread of the daemon's process that turns each window's
// bytes into its parsed lines, so the host's event loop parses no window a
// fold reads. It loads only the line parse (the bundle embeds this graph
// alone), and answers every request it is posted, in order.

import { parentPort } from "node:worker_threads";
import {
  parseLines,
  type ParseReply,
  type ParseRequest,
} from "./utils/transcript-window";
import { transcriptFormatOf } from "./agents/transcript-formats";

const port = parentPort;
// [LAW:no-silent-failure] Loaded anywhere but in a worker, it has no one to
// answer.
if (port === null)
  throw new Error("the transcript parse worker runs only as a worker thread");

// [LAW:no-silent-failure] A parse that throws ends the worker, as any defect
// in it does: the host fails the parse it died on, with the error.
port.on("message", ({ id, bytes, format }: ParseRequest) => {
  const reply: ParseReply = {
    id,
    parsed: parseLines(new Uint8Array(bytes), transcriptFormatOf(format)),
  };
  port.postMessage(reply);
});
