// Reading a drawn Frame as clicks: every link it drew, the effects a click on
// each fires, and which of those act on the machine rather than the daemon. The
// drive-bar harness, the benchmark, and the page that runs the daemon in the
// browser (site/) read links through here, the one same way.

import { sameBindings } from "./gesture.js";
import type { Frame } from "../render/frame";
import { hrefOfDrawnLink } from "../render/drawn-link.js";
import {
  decodeSegments,
  parseEffects,
  isBarLink,
  parseHandlerUrl,
  VERB_RUN,
  VERB_ATTACH_RENDERER,
  VERB_COPY,
  VERB_COPY_DIAGNOSTIC,
  VERB_COPY_PANEL,
  VERB_SCROLL_DIAGNOSTIC,
  VERB_DISPATCH,
  VERB_OPEN_VSCODE,
  SEGMENTED_VERBS,
} from "./wire";
import { unprovenLink } from "./link-signer";

/** One link the bar drew: its visible text and its URL. */
export interface DrawnLink {
  readonly text: string;
  readonly url: string;
}

/**
 * Every link a frame draws, by visible text, row by row. Runs of one URI with
 * nothing visible between them are one click target on the screen, whatever
 * look each drew in: a theme name's swatch, a cell of several runs.
 *
 * [LAW:dataflow-not-control-flow] A row is cut into stretches of one URI, the
 * stretches with none among them, and those fall away at the end.
 */
export function linksOf({ rows }: Pick<Frame, "rows">): DrawnLink[] {
  return rows.flatMap((row) =>
    linkStretches(row).flatMap(({ url, text }) =>
      url === undefined ? [] : [{ url, text: text.trim() }],
    ),
  );
}

// [LAW:one-source-of-truth] A graphical host needs the same click boundaries
// with the original runs' styles intact. The range is half-open.
export function linkStretches({ runs }: Frame["rows"][number]) {
  const stretches: Array<{
    start: number;
    end: number;
    url: string | undefined;
    text: string;
  }> = [];
  for (const [start, { link, text }] of runs.entries()) {
    if (text === "") continue;
    const url = link === undefined ? undefined : hrefOfDrawnLink(link);
    const last = stretches.at(-1);
    const previous = last && runs[last.start]!.region;
    const region = runs[start]!.region;
    if (
      last &&
      last.url === url &&
      previous?.name === region?.name &&
      (!previous || !region || sameBindings(previous.gestures, region.gestures))
    ) {
      last.text += text;
      last.end = start + 1;
    } else {
      stretches.push({ start, end: start + 1, url, text });
    }
  }
  return stretches;
}

export interface DecodedEffect {
  readonly verb: string;
  readonly args: string[];
}

// [LAW:one-source-of-truth] Decode an effect's value the way its daemon handler
// does, from the wire's own list (src/click/wire.ts SEGMENTED_VERBS): those
// verbs' values are `/`-separated segments; every other verb takes ONE
// argument, the whole value decoded once, so a direct `copy/a/b`
// reports one arg "a/b" (exactly what the copy handler copies).
function decodeArgs(verb: string, value: string): string[] {
  if (SEGMENTED_VERBS.has(verb)) return decodeSegments(value);
  return [decodeURIComponent(value)];
}

// [LAW:no-silent-failure] A link a bar DREW, as the daemon splits it once it
// has opened its signature. A reader of drawn links holds links the renderer
// wrote, so one the daemon would refuse is a bug in the draw, thrown here
// rather than carried as a refusal.
export function clickOf(url: string): { verb: string; value: string } {
  const link = parseHandlerUrl(unprovenLink(url));
  if (!link.ok) throw new Error(link.problem);
  return { verb: link.verb, value: link.value };
}

/** A click URL's ordered effect list (verb + decoded args); a direct URL is the one-effect case. */
export function effectsOf(url: string): DecodedEffect[] {
  const { verb, value } = clickOf(url);
  if (verb !== VERB_DISPATCH) return [{ verb, args: decodeArgs(verb, value) }];
  return parseEffects(value).map((e) => ({
    verb: e.verb,
    args: decodeArgs(e.verb, e.value),
  }));
}

/** The effects a click on `link` fires, `verb arg…` each, `;` between; `sessionId` reads as `<session>`. */
export function describeLink(link: DrawnLink, sessionId: string): string {
  if (!isBarLink(link.url)) return `opens ${link.url}`;
  return effectsOf(link.url)
    .map(({ verb, args }) =>
      [verb, ...args.map((a) => (a === sessionId ? "<session>" : a))].join(" "),
    )
    .join(" ; ");
}

/**
 * The verbs whose handler acts on the machine outside the daemon, and what each
 * does there. A bar driven anywhere but a real session (the harness, the page)
 * does not send a click carrying one.
 *
 * The verbs that act through what the session REPORTS are not here, because a
 * driven bar reports an isolated machine: slash types into the tmux pane the
 * session's hint names (a driven bar either reports no pane, so the bar draws
 * no slash control, or names a socket no tmux server listens on, so the daemon
 * refuses the click). Its refusals go on the bar.
 */
export const HOST_VERBS: ReadonlyMap<string, string> = new Map([
  [VERB_ATTACH_RENDERER, "restarts the selected Claude session"],
  [VERB_COPY, "copies to the clipboard"],
  [VERB_SCROLL_DIAGNOSTIC, "scrolls the diagnostic viewer"],
  [VERB_COPY_DIAGNOSTIC, "copies a diagnostic to the clipboard"],
  [VERB_COPY_PANEL, "copies a text panel to the clipboard"],
  [VERB_OPEN_VSCODE, "opens a file in VS Code"],
  [VERB_RUN, "runs a program the config declares"],
]);
