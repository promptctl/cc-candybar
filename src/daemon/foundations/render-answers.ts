// [LAW:single-enforcer] The replies a request that failed is answered with,
// whichever side drew it.

import { PROTOCOL_VERSION, encodeJsonFrame, type Refusal } from "./protocol";
import { failureOf } from "./host-failure.js";

// A value as it crosses the wire: the value its frame carries, its JSON text,
// the frame, and why the value meant could not be sent, when it could not.
export interface Framed<T> {
  readonly sent: T;
  readonly json: string;
  readonly frame: Buffer;
  readonly unsent: Error | null;
}

// [LAW:single-enforcer] The one fallback for a value no reader would take
// (one past the frame cap, or one that does not serialize): it is sent as the
// render failure naming why, drawn by the encoding the value would have had,
// which always fits. A reply is answered RENDER_FAILED, and a lane's pushed
// frame is the failure as that lane draws a render that failed.
export function framed<T>(
  value: T,
  encode: (value: T) => string,
  failure: (failed: Refusal) => T,
): Framed<T> {
  try {
    const json = encode(value);
    return { sent: value, json, frame: encodeJsonFrame(json), unsent: null };
  } catch (e) {
    const sent = failure(renderFailed(e));
    const json = encode(sent);
    return {
      sent,
      json,
      frame: encodeJsonFrame(json),
      unsent: e instanceof Error ? e : new Error(String(e)),
    };
  }
}

// [LAW:single-enforcer] The one reply to a request that failed — a render's own
// throw, a turn's failure, or any other handler's throw that reached the
// connection — saying the failure's message.
export const failedWith = (message: string): Refusal => ({
  ok: false,
  error: message,
  code: "RENDER_FAILED",
  daemonV: PROTOCOL_VERSION,
});

export const renderFailed = (err: unknown): Refusal =>
  failedWith(failureOf(err).message);
