import {
  parseResponse,
  type Response,
} from "../../src/daemon/foundations/protocol";
import { parseFrame, type Frame } from "../../src/render/frame";
import type { Present } from "../../src/renderer-interface/interface";

// The JSON text a client is sent, as it reads it: a reply's `json`, or the
// `answer` a renderer spelled, which the daemon relays unread.
export const responseOf = (
  sent: { readonly json: string } | { readonly answer: string },
): Response => parseResponse(JSON.parse("json" in sent ? sent.json : sent.answer));

// The frame a present answers its request with, for a request that asked
// for the `frame` encoding.
export function presentedFrame(present: Pick<Present, "answer">): Frame<string> {
  if (present.answer.kind === "failed")
    throw new Error(`the present's frame was not encoded: ${present.answer.reason}`);
  const answer = present.answer.value;
  const resp = responseOf({ answer });
  if (!resp.ok || !("frame" in resp))
    throw new Error(`the present answered no frame: ${answer}`);
  return parseFrame(resp.frame);
}
