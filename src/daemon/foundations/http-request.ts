// HTTP/1.1 on the daemon's socket, for the one client that can speak nothing
// else: the cc-candybar plugin's hooks module inside Claude Code, which
// reaches a unix socket only through `$.http.fetch`. One request per
// connection, answered with `Connection: close`, as a frame connection
// carries one frame.

import { MAX_FRAME_BYTES, ProtocolError, type Response } from "./protocol.js";

// [LAW:single-enforcer] Which protocol a connection speaks, from its first
// byte. A frame starts with its big-endian length, at most MAX_FRAME_BYTES
// (0x01000000), so its first byte is 0x00 or 0x01; an HTTP request starts
// with its method, in capital ASCII letters.
export const startsHttp = (firstByte: number): boolean =>
  firstByte >= 0x41 && firstByte <= 0x5a;

export interface HttpRequest {
  readonly method: string;
  readonly target: string;
  readonly body: string;
}

const HEAD_END = "\r\n\r\n";
// A request line and a few headers; past this, the sender is not the plugin.
const MAX_HEAD_BYTES = 16 * 1024;

// The head's reading: the request line and the body's length.
function headOf(head: string): Omit<HttpRequest, "body"> & { length: number } {
  const [line = "", ...headers] = head.split("\r\n");
  const [method, target, version, ...rest] = line.split(" ");
  if (!method || !target || rest.length || !version?.startsWith("HTTP/1."))
    throw new ProtocolError(
      `not an HTTP/1 request line: ${JSON.stringify(line)}`,
    );
  let length = 0;
  for (const header of headers) {
    const colon = header.indexOf(":");
    if (colon < 1)
      throw new ProtocolError(`not an HTTP header: ${JSON.stringify(header)}`);
    const name = header.slice(0, colon).trim().toLowerCase();
    const value = header.slice(colon + 1).trim();
    if (name === "transfer-encoding")
      throw new ProtocolError("a body is read by Content-Length alone");
    if (name === "content-length") {
      length = Number(value);
      if (!/^\d+$/.test(value) || length > MAX_FRAME_BYTES)
        throw new ProtocolError(`Content-Length ${JSON.stringify(value)}`);
    }
  }
  return { method, target, length };
}

// [LAW:single-enforcer] The one HTTP request reader, the counterpart of
// makeFrameReader: it reads one request and nothing after it, and a request
// it cannot read reaches `onError` as a ProtocolError, once.
export function makeHttpRequestReader(
  onRequest: (request: HttpRequest) => void,
  onError: (err: Error) => void,
): (chunk: Buffer) => void {
  let buf: Buffer | null = Buffer.alloc(0);
  let head: ReturnType<typeof headOf> | null = null;
  let bodyAt = 0;
  // The request once it has all arrived, null while it is arriving.
  const read = (all: Buffer): HttpRequest | null => {
    if (head === null) {
      const end = all.indexOf(HEAD_END);
      if (end === -1) {
        if (all.length > MAX_HEAD_BYTES)
          throw new ProtocolError(`an HTTP head past ${MAX_HEAD_BYTES} bytes`);
        return null;
      }
      head = headOf(all.subarray(0, end).toString("latin1"));
      bodyAt = end + HEAD_END.length;
    }
    if (all.length < bodyAt + head.length) return null;
    const body = all.subarray(bodyAt, bodyAt + head.length).toString("utf8");
    return { method: head.method, target: head.target, body };
  };
  return function feed(chunk: Buffer): void {
    if (buf === null) return;
    buf = Buffer.concat([buf, chunk]);
    let request: HttpRequest | null;
    try {
      request = read(buf);
    } catch (e) {
      buf = null;
      return onError(e instanceof Error ? e : new Error(String(e)));
    }
    if (request === null) return;
    buf = null;
    // A handler's throw is its own, never read as a malformed request.
    onRequest(request);
  };
}

// [LAW:dataflow-not-control-flow] A refusal's HTTP status, by its code.
const STATUS = {
  BAD_REQUEST: 400,
  VERSION_MISMATCH: 400,
  SWITCHED_OFF: 409,
  TIMEOUT: 503,
  RENDER_FAILED: 500,
} as const satisfies Record<Extract<Response, { ok: false }>["code"], number>;

const REASON: Readonly<Record<number, string>> = {
  200: "OK",
  400: "Bad Request",
  409: "Conflict",
  500: "Internal Server Error",
  503: "Service Unavailable",
};

// A response, whole, as the bytes of an HTTP/1.1 answer: its status from
// whether it is a refusal, and itself as the JSON body.
export function encodeHttpResponse(resp: Response): Buffer {
  const status = resp.ok ? 200 : STATUS[resp.code];
  const body = Buffer.from(JSON.stringify(resp), "utf8");
  const head =
    `HTTP/1.1 ${status} ${REASON[status]}\r\n` +
    "Content-Type: application/json\r\n" +
    `Content-Length: ${body.length}\r\n` +
    "Connection: close\r\n\r\n";
  return Buffer.concat([Buffer.from(head, "latin1"), body]);
}
