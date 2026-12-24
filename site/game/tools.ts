import { compile, describe, edit, pageGame, sprites, type Game } from "../../examples/plugins/service/arcade.mjs";
import { readPage } from "../../examples/plugins/service/html.mjs";
import { diagnosticMessage } from "../../src/utils/describe-value";
import { endTurn, recordResponse, type Inference, type Outcome, type Session } from "../repair";
import { answerSettings } from "./grammar";
import { editRequest, syntax } from "./intent";

/** The game a saved page carries. */
export const savedGame = (html: string): Game => pageGame(readPage(html).scripts);

// The settings a change removed and added, in the game's canonical order.
function changes(before: Game, after: Game) {
  const old = describe(before).split("\n");
  const now = describe(after).split("\n");
  return [
    ...old.filter((line) => !now.includes(line)).map((line) => "- " + line),
    ...now.filter((line) => !old.includes(line)).map((line) => "+ " + line),
  ].join("\n");
}

// [LAW:single-enforcer] Qwen's lines and the visitor's /game lines change the
// saved game here, as one change: all of them apply to a playable game and
// the page is saved, or nothing is.
export function change(session: Pick<Session, "savePage">, game: Game, lines: string): Outcome {
  let next: Game;
  try {
    next = edit(game, lines);
  } catch (error) {
    return { state: "failed", error: diagnosticMessage(error) + " The game is unchanged." };
  }
  const diff = changes(game, next);
  if (!diff) return { state: "returned", result: "No changes. The game already has these settings." };
  const saved = session.savePage(compile(next));
  return saved.state === "failed" ? saved : { state: "returned", result: diff + "\n" + saved.result };
}

// [LAW:effects-at-boundaries] One inference turns the request into game
// settings. The game, never the page or the conversation, is its input, so
// its cost depends on the request and not on how long the session has run.
export async function play(message: string, session: Session, infer: Inference) {
  const { record, now, signal } = session;
  record({ at: now(), kind: "prompt" });
  const game = savedGame(session.source);
  signal.throwIfAborted();
  const id = session.id + "-1";
  session.output("Edit game", { id, state: "pending", action: "EDIT" });
  const result = await infer(editRequest(message, game));
  signal.throwIfAborted();
  // Qwen's answer is its call to Edit, whose result is the turn's last step.
  recordResponse(session, id + "-edit", result, { kind: "call", id, name: "Edit" });
  const outcome: Outcome = result.truncated
    ? { state: "failed", error: "Qwen ran out of space. Ask for fewer changes at once. The game is unchanged." }
    : change(session, game, answerSettings(result.content));
  record({ at: now(), kind: "result", ids: [id], failed: outcome.state === "failed" });
  endTurn(session, id + "-end");
  const text = ["Qwen wrote", result.content, outcome.state === "failed" ? "ERROR " + outcome.error : outcome.result].join("\n");
  session.output(text, { id, action: "EDIT", ...outcome });
  return "You › " + message + "\n" + text;
}

// What a visitor can build, from the vocabulary the game itself accepts.
export const guide = [
  "Describe a game or one change to it. Qwen answers with game settings, and the game changes only if all of them apply.",
  "/game <settings>  Apply settings yourself, separated by ;",
  "/source           Print the saved page and its settings",
  ...syntax,
  "Sprites   " + Object.entries(sprites).map(([name, glyph]) => glyph + " " + name).join("  "),
  "Play      arrows or WASD move · Space fires · P pauses · R restarts",
];
