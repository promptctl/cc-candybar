// The renderer's click turn: what a click means is the verb its link names,
// acted on in this turn, so the turn's output reads the subscriptions as they
// stand once the act has landed (its commit).

import type { Effect, Event } from "../renderer-interface/interface.js";
import type { MainRendererParts } from "./verbs/port.js";
import {
  noteFacts,
  type RequestFacts,
} from "../daemon/foundations/request-event.js";
import { BadVerbArgs } from "../daemon/foundations/verb-error.js";
import {
  admitClick,
  parseHandlerUrl,
  type AdmittedClick,
} from "../click/wire.js";
import { placementSuffixes } from "../config/layout-ops.js";

type ClickEvent = Extract<Event, { kind: "click" }>;

export function clickTurn(
  { verbs }: Pick<MainRendererParts, "verbs">,
  click: AdmittedClick,
  { context, placementSeed }: Pick<ClickEvent, "context" | "placementSeed">,
  // Where the click's config changes go, and what its turn's record notes,
  // kept by the turn even when the handler throws.
  effects: Effect[],
  record: RequestFacts,
): void {
  verbs.click(click, {
    context,
    effects,
    record,
    placementSuffix: placementSuffixes(placementSeed),
  });
}

// [LAW:parse-dont-validate] A link whose tail carried this daemon's token,
// read as the click it names. The tail names `session`, the one session the
// click acts for: an effect's own argument cannot switch that identity. The
// token says only that a bar drew some link, so what the link asks is the
// verbs' to check against what this renderer drew.
export function readClick(
  { link, session }: Pick<ClickEvent, "link" | "session">,
  record: RequestFacts,
): AdmittedClick {
  const url = parseHandlerUrl(link);
  if (!url.ok) throw new BadVerbArgs(url.problem);
  // [LAW:nothing-unseen] Named before its arguments are read, so a click
  // they refuse still says which verb it was.
  noteFacts(record, { verb: url.verb });
  const click = admitClick(url.verb, url.value);
  if (click.scope === "global") return { ...click, session };
  if (click.session !== session)
    throw new BadVerbArgs(
      "the link's action and its frame name different sessions",
    );
  return click;
}
