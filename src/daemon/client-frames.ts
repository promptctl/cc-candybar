// A session's frame stream, read from the daemon (the subscribe request,
// src/daemon/frame-feed.ts): every frame the daemon pushes, until the stream
// ends. One stream is one connection; keeping a stream up across daemon
// restarts is the caller's (src/frames-cli.ts).

import net from "node:net";
import {
  PROTOCOL_VERSION,
  encodeFrame,
  makeFrameReader,
  parseResponse,
  type OwnerFacts,
  type Response,
  type LaunchRequest,
  type PaneEnrollment,
  type SubscribeRequest,
} from "./foundations/protocol";
import type { Lane } from "../config/lanes";

// [LAW:types-are-the-program] Why a stream ended: the caller closed it, the
// daemon closed it (a restart, a shutdown), the daemon answered the subscribe
// with a refusal instead of frames (`resp`: too busy, a request it does not
// accept, another protocol version, a lane the renderer does not select — which also ends a
// stream already running), or the connection failed (no daemon listening, a
// frame that would not parse).
export type StreamEnd =
  | { readonly kind: "closed-here" }
  | { readonly kind: "closed-there" }
  | { readonly kind: "refused"; readonly resp: Refusal }
  | { readonly kind: "failed"; readonly error: Error };

type Refusal = Extract<Response, { ok: false }>;

export interface FrameStream {
  close(): void;
}

// [LAW:parse-dont-validate] Whether a message on a stream is its end: a frame
// that could not be drawn says so with RENDER_FAILED, and is a frame; every
// other failure code is the daemon refusing the subscribe itself, which ends
// the stream. The native follower decides by the same cases
// (test/fixtures/frame-follow-cases.json, `message`).
export function isRefusal(resp: Response): resp is Refusal {
  return !resp.ok && resp.code !== "RENDER_FAILED";
}

// Each pushed frame is the message the daemon sent for the lane — the bar, or
// why it could not be drawn — handed to `onFrame` as the daemon sent it, and a
// refusal ends the stream rather than reaching it. `onEnd` is called once.
export function openFrameStream(
  sockPath: string,
  sessionId: string,
  lane: Lane,
  onFrame: (resp: Response, wireBytes: number) => void,
  onEnd: (end: StreamEnd) => void,
  owner?: OwnerFacts,
): FrameStream {
  const subscribe: SubscribeRequest = {
    v: PROTOCOL_VERSION,
    kind: "subscribe",
    sessionId,
    lane,
    ...(owner !== undefined && { owner }),
  };
  return openStream(
    sockPath,
    () => subscribe,
    (raw, wireBytes) => {
      const resp = parseResponse(raw);
      if (isRefusal(resp)) return resp;
      onFrame(resp, wireBytes);
      return null;
    },
    onEnd,
  );
}

// A connection that holds open: a subscription, a pane's enrollment or a
// launch. `opens` makes its one frame as it connects, so a caller that
// reconnects says what the connection that reached the daemon carried.
export function openStream(
  sockPath: string,
  opens: () => SubscribeRequest | PaneEnrollment | LaunchRequest,
  read: (raw: unknown, wireBytes: number) => Refusal | null,
  onEnd: (end: StreamEnd) => void,
): FrameStream {
  let end: StreamEnd | null = null;
  const finish = (why: StreamEnd): void => {
    if (end !== null) return;
    end = why;
    sock.destroy();
    onEnd(why);
  };
  const sock = net.createConnection({ path: sockPath });
  sock.once("connect", () => sock.write(encodeFrame(opens())));
  sock.on(
    "data",
    makeFrameReader(
      (frame, wireBytes) => {
        // [LAW:parse-dont-validate] A frame that is no response throws its
        // ProtocolError into the failure below, as a malformed frame does.
        const refusal = read(frame, wireBytes);
        if (refusal) finish({ kind: "refused", resp: refusal });
        // [LAW:single-enforcer] An ended stream reads no more, so nothing
        // reaches `onFrame` after `onEnd`.
        return end === null ? "more" : "done";
      },
      (error) => finish({ kind: "failed", error }),
    ),
  );
  sock.on("error", (error) => finish({ kind: "failed", error }));
  sock.on("close", () => finish({ kind: "closed-there" }));
  return { close: () => finish({ kind: "closed-here" }) };
}
