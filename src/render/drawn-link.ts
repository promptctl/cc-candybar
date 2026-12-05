import type { SessionId } from "../daemon/foundations/session-id.js";
import {
  effectsUrl,
  VERB_RUN,
  VERB_REPO_CONFIG,
  type Effect,
  type EvaluatedRun,
} from "../click/wire.js";
import type { GestureName } from "../click/gesture.js";
import type { RepoAnswer } from "../config/loader/repo-gate.js";
import type { Frame } from "./frame.js";

export interface DrawnRun {
  readonly kind: "run";
  readonly session: SessionId;
  readonly action: string;
  readonly evaluated: EvaluatedRun;
}

export type DrawnEffect =
  | (Omit<Effect, "verb"> & {
      readonly verb: Exclude<
        Effect["verb"],
        typeof VERB_RUN | typeof VERB_REPO_CONFIG
      >;
    })
  | DrawnRun;

// [LAW:types-are-the-program] A generated click carries its drawing session
// and the arguments that were on screen. A literal href carries only its URL.
export interface DrawnAction {
  readonly kind: "action";
  readonly effects: readonly DrawnEffect[];
  readonly description?: string;
  // A region a template bound by name carries it, and what its other gestures
  // run: what the pane's hit map and its hover read. A region drawn from
  // effects alone has neither, so it is never hovered and answers a click only.
  readonly region?: Region;
}

// The action a region is bound to and what each of its other gestures runs.
export interface Region {
  readonly name: string;
  readonly gestures: Readonly<Record<GestureName, readonly DrawnEffect[]>>;
  // What a click means in hover mode (src/config/click-mode.ts): the region's
  // `hover` binding, or the write that makes it the hovered region. Only the
  // draw's click-mode step reads it, and a frame it has been through carries
  // none, the same absence a region with no binding for a mode shows.
  readonly hover?: readonly DrawnEffect[];
}

export function actionTarget(
  effects: readonly DrawnEffect[],
  description?: string,
  region?: Region,
): DrawnAction {
  return {
    kind: "action",
    effects,
    ...(description === undefined ? {} : { description }),
    ...(region === undefined ? {} : { region }),
  };
}

export interface DrawnRepoAnswer {
  readonly kind: "repo-answer";
  readonly session: SessionId;
  readonly dir: string;
  readonly answer: RepoAnswer;
}

export type LinkTarget =
  | DrawnAction
  | DrawnRepoAnswer
  | { readonly kind: "href"; readonly url: string };

// Strings carry ordinary hrefs and the remaining generated URLs.
export type DrawnLink = string | LinkTarget;

// [LAW:one-source-of-truth] A drawn link's address. A run names what the
// draw evaluated, which its click runs only if the renderer's view of the
// session delivered it (`drawnRuns`). An authored href supplies its own.
export function hrefOfDrawnLink(link: DrawnLink): string {
  if (typeof link === "string") return link;
  switch (link.kind) {
    case "href":
      return link.url;
    case "repo-answer": {
      const { session, dir, answer } = link;
      return effectsUrl([
        { verb: VERB_REPO_CONFIG, args: [session, dir, answer] },
      ]);
    }
    case "action":
      return effectsUrl(link.effects.map(emitted), link.description);
  }
}

function emitted(effect: DrawnEffect): Effect {
  if ("verb" in effect) return effect;
  const { session, action } = effect;
  return { verb: VERB_RUN, args: [session, action, evaluatedArg(effect)] };
}

// The argument a run's link carries of what the draw evaluated.
const evaluatedArg = (run: DrawnRun): string => JSON.stringify(run.evaluated);

// [LAW:one-source-of-truth] A run as its link names it: its action and the
// evaluation it carries. The draw lists the runs it delivers by this, and a
// run click is looked up by it.
export const drawnRunKey = (action: string, evaluated: string): string =>
  JSON.stringify([action, evaluated]);

// [LAW:single-enforcer] The runs a frame's links can launch, a link's own and
// its region's other gestures alike. Anyone who holds one bar link can write
// another, so a run click launches only what the renderer itself drew
// (src/renderer/verbs/index.ts), never a program a link names.
export function drawnRuns({ rows }: Pick<Frame, "rows">): ReadonlySet<string> {
  return new Set(
    rows
      .flatMap(({ runs }) => runs.flatMap(({ link }) => effectsOfLink(link)))
      .flatMap((effect) =>
        "verb" in effect
          ? []
          : [drawnRunKey(effect.action, evaluatedArg(effect))],
      ),
  );
}

function effectsOfLink(link: DrawnLink | undefined): readonly DrawnEffect[] {
  if (link === undefined || typeof link === "string" || link.kind !== "action")
    return [];
  return [
    ...link.effects,
    ...Object.values(link.region?.gestures ?? {}).flat(),
  ];
}
