import {
  blank, contacts, controls, goalLine, limits, moves, scoring, sprites, themes, titleCharacters,
  type Contact, type Game, type Goal, type Group,
} from "../../examples/plugins/service/arcade.mjs";

// [LAW:types-are-the-program] The lines Qwen may write are facts about the
// game alone, never a reading of the request: Qwen reads the request, and the
// grammar holds it to answers that are real changes to this game. A grammar
// that guessed what a request means would leave the model no way to write
// what was asked whenever the guess was wrong.

const spriteNames = Object.keys(sprites) as (keyof typeof sprites)[];
const themeNames = Object.keys(themes) as (keyof typeof themes)[];

const literal = (text: string) => JSON.stringify(text);
const choice = (words: readonly (string | number)[]) => "(" + words.map((word) => literal(String(word))).join(" | ") + ")";
const numbers = ([min, max]: readonly [number, number]) => Array.from({ length: max - min + 1 }, (_, i) => min + i);
const besides = <T,>(values: readonly T[], current: T) => values.filter((value) => value !== current);
const goals: readonly Goal[] = [
  ...numbers(limits.score).map((points): Goal => ({ kind: "score", points })),
  ...numbers(limits.survive).map((seconds): Goal => ({ kind: "survive", seconds })),
];
const setting = (name: string, values: readonly (string | number)[]) => literal(name + " ") + " " + choice(values);

// A title's characters, one by one, so a title rule can leave one out. A
// name a model invents starts with a capital, as a title does.
const expand = (ranges: string) =>
  [...ranges.matchAll(/(.)-(.)|(.)/gu)].flatMap(([, from, to, single]) =>
    single !== undefined ? [single] : numbers([from!.codePointAt(0)!, to!.codePointAt(0)!]).map((code) => String.fromCodePoint(code)));
const titleChars = expand(titleCharacters);
const capitals = expand("A-Z");
const charClass = (chars: readonly string[]) => "[" + chars.map((char) => (/[\]\\^-]/.test(char) ? "\\" + char : char)).join("") + "]";
const tail = (most: number) => (most > 0 ? " " + charClass(titleChars) + "{0," + most + "}" : "");
const longest = limits.title[1];
const anyTitle = charClass(capitals) + tail(longest - 1);
// Every title but `current`: one that parts from it at some character, ends
// before it, or runs on past it.
function otherTitle(current: string): string {
  if (!capitals.includes(current[0]!)) return anyTitle;
  const chars = [...current];
  const prefix = (end: number) => (end ? literal(chars.slice(0, end).join("")) + " " : "");
  const parts = chars.map((char, i) => {
    const others = (i ? titleChars : capitals).filter((other) => other !== char);
    return prefix(i) + charClass(others) + tail(longest - i - 1);
  });
  const shorter = chars.slice(1).map((_, i) => literal(chars.slice(0, i + 1).join("")));
  const longer = chars.length < longest ? [literal(current) + " " + charClass(titleChars) + "{1," + (longest - chars.length) + "}"] : [];
  return "(" + [...parts, ...shorter, ...longer].join(" | ") + ")";
}

// One new group, numbered, of any sprite and movement, touching it doing
// one of the contacts given.
const newGroup = (number: number, touch: readonly Contact[]) =>
  literal("group " + number + " ") + " sprite " + literal(" ") + " move " + literal(" ") + " " + choice(touch) + " " + literal(" ") + " count";

// Rules for one or more of the slots, in order, each at most once. Its root
// is `<name>_0`.
function ordered(name: string, slots: readonly string[], separator: string): string[] {
  const rule = (i: number) => name + "_" + i;
  return slots.map((slot, i) =>
    rule(i) + " ::= " + (i === slots.length - 1 ? slot : slot + " (" + literal(separator) + " " + rule(i + 1) + ")? | " + rule(i + 1)));
}
// Every choice of one to `most` of `count` items, each in item order.
const picks = (count: number, most: number, from = 0): number[][] =>
  most === 0 ? [] : numbers([from, count - 1]).flatMap((first) => [[first], ...picks(count, most - 1, first + 1).map((rest) => [first, ...rest])]);

/** How many things one request may change: the game changes one thing at a time. */
export const reach = 3;

// [LAW:types-are-the-program] A change names what it changes before it
// writes anything: a small model shown a game in its own lines goes on
// writing every line it is allowed, so it reads the request and chooses its
// one to three items first, and the grammar holds it to one line for each.
// Each line sets a value the game doesn't have, so a line that changes
// nothing can't be written; a group is changed or removed, by the game's own
// number, and a new group takes the next one.
function change(game: Game): string[] {
  const settings = [
    { name: "title", line: literal("title ") + " " + otherTitle(game.title) },
    { name: "theme", line: setting("theme", besides(themeNames, game.theme)) },
    { name: "hero", line: setting("hero", besides(spriteNames, game.hero)) },
    { name: "controls", line: setting("controls", besides(controls, game.controls)) },
    { name: "pace", line: setting("pace", besides(numbers(limits.pace), game.pace)) },
    { name: "lives", line: setting("lives", besides(numbers(limits.lives), game.lives)) },
    { name: "blaster", line: setting("blaster", [game.blaster ? "off" : "on"]) },
    { name: "goal", line: choice(besides(goals.map(goalLine), goalLine(game.goal))) },
  ];
  const fields = (group: Group) => [
    choice(besides(spriteNames, group.sprite)),
    choice(besides(moves, group.move)),
    choice(besides(contacts, group.contact)),
    choice(besides(numbers(limits.count), group.count)),
  ];
  const groups = game.groups.map((_, i) => ({
    name: "group " + (i + 1),
    line: literal("group " + (i + 1) + " ") + " fields" + (i + 1) + "_0 | " + literal("remove group " + (i + 1)),
  }));
  const next = game.groups.length + 1;
  const arriving = next <= limits.groups[1] ? [{ name: "new group", line: newGroup(next, contacts) }] : [];
  const items = [...settings, ...groups, ...arriving];
  return [
    "change ::= " + picks(items.length, reach).map((pick) =>
      literal("change " + pick.map((i) => items[i]!.name).join(", ") + "\n") + " " + pick.map((i) => "item_" + i).join(" " + literal("\n") + " ")).join(" | "),
    ...items.map((item, i) => "item_" + i + " ::= " + item.line),
    ...game.groups.flatMap((group, i) => ordered("fields" + (i + 1), fields(group), " ")),
  ];
}

/** The game settings in an answer: a change's lines without its header, or a new game whole. */
export const answerSettings = (answer: string) => (answer.startsWith("change ") ? answer.slice(answer.indexOf("\n") + 1) : answer);

// [LAW:types-are-the-program] A new game is written from a blank one: its
// title, theme, hero, goal and board always, and controls, pace, lives and
// the blaster only where they differ from the blank's. It is playable by
// construction: a score goal comes only with a board that earns points.
function fresh(): string[] {
  const optional = (name: "controls" | "pace" | "lives", values: readonly (string | number)[]) =>
    " (" + literal("\n") + " " + setting(name, besides(values, blank[name])) + ")?";
  const goalsOf = (kind: Goal["kind"]) => choice(goals.filter((goal) => goal.kind === kind).map(goalLine));
  // Groups i on, any contacts: one or more.
  const board = (i: number): string =>
    "board_" + i + " ::= " + newGroup(i, contacts) + (i < limits.groups[1] ? " (" + literal("\n") + " board_" + (i + 1) + ")?" : "");
  // Groups i on, with at least one that earns points with the blaster `on`.
  const earning = (on: boolean, i: number): string => {
    const earns = scoring(on);
    const rest = contacts.filter((contact) => !earns.includes(contact));
    const name = (n: number) => "earning_" + (on ? "on" : "off") + "_" + n;
    const scored = newGroup(i, earns) + (i < limits.groups[1] ? " (" + literal("\n") + " board_" + (i + 1) + ")?" : "");
    const later = i < limits.groups[1] ? " | " + newGroup(i, rest) + " " + literal("\n") + " " + name(i + 1) : "";
    return name(i) + " ::= " + scored + later;
  };
  const ending = (on: boolean) =>
    "(" + goalsOf("score") + " " + literal("\n") + " earning_" + (on ? "on" : "off") + "_1 | "
    + goalsOf("survive") + " " + literal("\n") + " board_1)";
  const boards = numbers(limits.groups);
  return [
    "fresh ::= " + [literal("clear\ntitle ") + " " + anyTitle, setting("theme", themeNames), setting("hero", spriteNames)].join(" " + literal("\n") + " ")
      + optional("controls", controls) + optional("pace", numbers(limits.pace)) + optional("lives", numbers(limits.lives))
      + " " + literal("\n") + " (" + literal("blaster on\n") + " " + ending(true) + " | " + ending(false) + ")",
    ...boards.map(board),
    ...[true, false].flatMap((on) => boards.map((i) => earning(on, i))),
  ];
}

/** The decoding grammar for an answer to a request about `game`: a change to it, or a new game. */
export function grammar(game: Game): string {
  return [
    "root ::= change | fresh",
    ...change(game),
    ...fresh(),
    "sprite ::= " + choice(spriteNames),
    "move ::= " + choice(moves),
    "count ::= " + choice(numbers(limits.count)),
  ].join("\n");
}
