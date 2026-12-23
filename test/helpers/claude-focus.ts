// Claude Code's plugin as the daemon hears it: an instance reporting the
// conversation it shows and whether it holds the keyboard. A focus report is
// what binds the WebKit display to a session.
import net from "node:net";
import { OBSERVATION_PATH, type Focus } from "../../plugin/hooks/observation";
import { atTestEnd } from "./test-end";

// [LAW:one-source-of-truth] The HTTP request the plugin's hook sends the
// daemon, as raw bytes.
export const observationRequest = (
  body: string,
  target: string = OBSERVATION_PATH,
): string =>
  `POST ${target} HTTP/1.1\r\nHost: cc-candybar\r\n` +
  `Content-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`;

export function claudeFocus(sockPath: string, pid: number) {
  // A claim stands while its connection is open; the daemon ends the older
  // one when a newer report takes its place.
  const claims: net.Socket[] = [];
  atTestEnd("Claude's focus claims", () => {
    for (const claim of claims) claim.destroy();
  });
  let seq = 0;
  const say = (focus: Focus, conversation: string) => {
    const body = JSON.stringify({
      pid,
      copy: "test-copy",
      seq: ++seq,
      said: { kind: "present", focus, conversation },
    });
    const claim = net.connect(sockPath);
    claim.write(observationRequest(body));
    claims.push(claim);
  };
  return { focus: (conversation: string) => say("focused", conversation) };
}
