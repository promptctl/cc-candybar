// [LAW:single-enforcer] The URL handler and CLI enter through the same check
// of a link's tail before a click reaches a renderer. The host reads nothing
// of the link's grammar: the renderer of the session it was drawn for decides
// what it means.

import { timingSafeEqual } from "node:crypto";
import {
  isLinkKeyId,
  LINK_TAIL_SEPARATOR,
  splitTail,
  untailedLink,
  type LinkTail,
} from "../click/link-tail.js";
import { isBarLink, URL_SCHEME } from "../click/wire.js";
import type { Asked } from "../utils/outcome.js";
import {
  parseSessionId,
  type ParsedSessionId,
  type SessionId,
} from "./foundations/session-id.js";

// A link whose tail carried this daemon's token: its address, and the session
// the tail names, which its click acts for. The token says a bar drew some
// link, not this one, so what the address asks is its renderer's to check.
export interface OpenedLink {
  readonly href: string;
  readonly session: SessionId;
}

// A refusal carries the link as a log may show it: without its tail, which
// holds the token.
export type ReadClick =
  | ({ readonly kind: "link" } & OpenedLink)
  | {
      readonly kind: "refused";
      readonly problem: string;
      readonly link: string;
    };

// [LAW:parse-dont-validate] A click opens only a bar link, and only against
// the tail this daemon gives its links; either refusal says why.
export function parseClick(url: string, own: Asked<LinkTail>): ReadClick {
  const opened: Asked<OpenedLink> = !isBarLink(url)
    ? {
        kind: "failed",
        reason: `expected a ${URL_SCHEME}:// link, got: ${url}`,
      }
    : own.kind === "ok"
      ? openLink(url, own.value)
      : own;
  return opened.kind === "failed"
    ? { kind: "refused", problem: opened.reason, link: untailedLink(url) }
    : { kind: "link", ...opened.value };
}

// [LAW:parse-dont-validate] The address a bar link carries and the session
// its tail names, or why it is refused: no tail, a tail of another shape,
// another daemon's id, a token that is not this daemon's, or no session.
// Never throws, so a refusal is the click's to say.
export function openLink(link: string, own: LinkTail): Asked<OpenedLink> {
  const failed = (reason: string): Asked<OpenedLink> => ({
    kind: "failed",
    reason,
  });
  const { href, tail } = splitTail(link);
  if (tail === null)
    return failed("the link carries no token: the bar did not draw it");
  const fields = tail.split(LINK_TAIL_SEPARATOR);
  if (fields.length !== 3)
    return failed(
      `the link's tail holds ${fields.length} fields, not a daemon's id, a session and a token: a build before this one drew it, and the bar's next redraw draws it anew, or it was changed after the bar drew it`,
    );
  const [id, encoded, token] = fields as [string, string, string];
  if (!isLinkKeyId(id))
    return failed(
      "the link's tail does not begin with the id of the daemon that drew it: it was changed after the bar drew it",
    );
  if (id !== own.id)
    return failed(
      `the link names daemon ${id}, not this one (${own.id}): if a bar on another machine drew it, no ssh forward for that daemon is open here (\`cc-candybar ssh-config ALIAS\` run on that machine prints one); if this machine's bar drew it, its link key has been replaced since`,
    );
  // Compared in constant time, once its length in bytes says it can be the
  // token.
  const given = Buffer.from(token);
  const held = Buffer.from(own.token);
  if (given.length !== held.length || !timingSafeEqual(given, held))
    return failed(
      "the link does not carry this daemon's token: the bar did not draw it",
    );
  const session = sessionOfTail(encoded);
  return session.ok
    ? { kind: "ok", value: { href, session: session.id } }
    : failed(`the link's session ${session.problem}`);
}

// The session a tail names, escaped as a link's arguments are.
function sessionOfTail(encoded: string): ParsedSessionId {
  let text: string;
  try {
    text = decodeURIComponent(encoded);
  } catch (error) {
    return { ok: false, problem: `is not escaped: ${String(error)}` };
  }
  return parseSessionId(text);
}
