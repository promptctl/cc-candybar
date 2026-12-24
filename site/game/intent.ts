import { contacts, controls, describe, limits, moves, sprites, themes, type Game } from "../../examples/plugins/service/arcade.mjs";
import type { InferenceRequest } from "../repair";
import { grammar, reach } from "./grammar";

const range = ([min, max]: readonly [number, number]) => min + "-" + max;

// [LAW:one-source-of-truth] The game's settings as Qwen and the visitor read
// them, from the language's own vocabulary and limits.
export const syntax = [
  "title NAME: the game's name",
  "theme THEME: the backdrop, one of " + Object.keys(themes).join(", "),
  "hero SPRITE: what the player moves",
  "controls " + controls.join(" or controls ") + ": sideways keeps the hero on the bottom row",
  "pace " + range(limits.pace) + ": how fast everything else moves, " + limits.pace[1] + " the fastest",
  "lives " + range(limits.lives),
  "blaster on or off: Space fires, and blasting something that hurts scores a point",
  "goal score N: win at N points, " + range(limits.score) + ", or goal survive N: win after N seconds, " + range(limits.survive),
  "group N SPRITE MOVE CONTACT COUNT: things on the board, at most " + limits.groups[1] + " groups. A new group takes the next number.",
  "MOVE is " + moves.join(", ") + ". CONTACT is what touching one does: " + contacts.join(", ") + ". COUNT is " + range(limits.count) + ".",
  "group N then any of SPRITE MOVE CONTACT COUNT changes those fields of group N. remove group N removes it. N is the number the game shows.",
];

const instructions = [
  "You change a small arcade game. The game is a list of settings, one per line.",
  "To change it, first write change and what the request changes, at most " + reach + ", from: title, theme, hero, controls, pace, lives, blaster, goal, group N, new group.",
  "Then write one setting line for each. Everything else keeps its value.",
  "To make a whole new game instead, write clear, then the new game's settings.",
  "Example: for \"Make the sharks chase me\" when group 2 is sharks, write:\nchange group 2\ngroup 2 chase",
];

/** One inference: the request and the game in, the lines that change it out. */
export function editRequest(request: string, game: Game): InferenceRequest {
  return {
    system: [...instructions, ...syntax, "SPRITE is one of " + Object.keys(sprites).join(", ") + "."].join("\n"),
    user: "Game:\n" + describe(game) + "\nRequest: " + request,
    grammar: grammar(game),
    max: 200,
  };
}
