// [LAW:single-enforcer] The URL handler and CLI enter through the same check
// of a link's tail before a click reaches a renderer. The host reads nothing
// of the link's grammar: the renderer of the session it was drawn for decides
// what it means.

import { timingSafeEqual } from "node:crypto";
import {
  isLinkKeyId,
  LINK_MAC_MARK,
  LINK_PROOF_SEPARATOR,
  type LinkTail,
} from "../click/link-tail.js";
import { isBarLink, URL_SCHEME } from "../click/wire.js";
import type { Asked } from "../utils/outcome.js";
import { parseSessionId, type SessionId } from "./foundations/session-id.js";

// A bar link the daemon's renderer drew: its address, and the session it
// was drawn for, which its click acts for.
export interface OpenedLink {
  readonly href: string;
  readonly session: SessionId;
}

export type ReadClick =
  | ({ readonly kind: "link" } & OpenedLink)
  | { readonly kind: "refused"; readonly problem: string };

export function parseClick(url: string, own: Asked<LinkTail>): ReadClick {
  if (!isBarLink(url))
    return {
      kind: "refused",
      problem: `expected a ${URL_SCHEME}:// link, got: ${url}`,
    };
  const opened = own.kind === "ok" ? openLink(url, own.value) : own;
  return opened.kind === "failed"
    ? { kind: "refused", problem: opened.reason }
    : { kind: "link", ...opened.value };
}

// [LAW:parse-dont-validate] The address a bar link carries and the session
// it was drawn for, or why it is refused: no tail, another daemon's id, or a
// token that is not this daemon's. Never throws, so a refusal is the click's
// to say.
export function openLink(link: string, own: LinkTail): Asked<OpenedLink> {
  const mark = link.lastIndexOf(LINK_MAC_MARK);
  if (mark === -1)
    return {
      kind: "failed",
      reason:
        "the link carries no token: the bar did not draw it, or drew it before its links carried one, and its next redraw does",
    };
  const [id, encoded, token, ...rest] = link
    .slice(mark + 1)
    .split(LINK_PROOF_SEPARATOR);
  if (id === undefined || !isLinkKeyId(id))
    return {
      kind: "failed",
      reason:
        "the link's tail does not begin with the id of the daemon that drew it: it was changed after the bar drew it",
    };
  if (id !== own.id)
    return {
      kind: "failed",
      reason: `the link names daemon ${id}, not this one (${own.id}): if a bar on another machine drew it, no ssh forward for that daemon is open here (\`cc-candybar ssh-config ALIAS\` run on that machine prints one); if this machine's bar drew it, its link key has been replaced since`,
    };
  // Compared in constant time, once its length says it can be the token.
  if (
    encoded === undefined ||
    token === undefined ||
    rest.length > 0 ||
    token.length !== own.token.length ||
    !timingSafeEqual(Buffer.from(token), Buffer.from(own.token))
  )
    return {
      kind: "failed",
      reason:
        "the link does not carry this daemon's token: the bar did not draw it, or drew it before its links carried one, and its next redraw does",
    };
  try {
    const session = parseSessionId(JSON.parse(decodeURIComponent(encoded)));
    return session.ok
      ? {
          kind: "ok",
          value: { href: link.slice(0, mark), session: session.id },
        }
      : { kind: "failed", reason: `the link's session ${session.problem}` };
  } catch (error) {
    return {
      kind: "failed",
      reason: `the link's session is malformed: ${String(error)}`,
    };
  }
}
