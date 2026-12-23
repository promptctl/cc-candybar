import {
  contacts, controls, describe, limits, moves, sprites, themes, titleCharacters,
  type Contact, type Game, type Goal, type Group, type Move, type Sprite, type Theme,
} from "../../examples/plugins/service/arcade.mjs";
import type { InferenceRequest } from "../repair";

// The settings a request can reach, in the game's canonical order. A request
// reaches only the parts it names, so the decoder cannot rewrite a setting
// nobody asked about.
export const parts = ["title", "theme", "hero", "controls", "pace", "lives", "blaster", "goal", "groups"] as const;
export type Part = (typeof parts)[number];

const spriteNames = Object.keys(sprites) as Sprite[];
const themeNames = Object.keys(themes) as Theme[];

// [LAW:one-source-of-truth] The words that name each part. Theme, movement
// and contact names come from the game's own vocabulary; a named sprite
// reaches the hero or the groups by how the request names it.
const named: Record<Part, readonly string[]> = {
  title: ["title", "rename", "call it", "called", "name it", "named"],
  // "More candy" asks for a sprite; "a candy world" names the theme by its word.
  theme: ["theme", "background", "backdrop", "scene", "world", "setting", "sky", ...themeNames.filter((theme) => !(theme in sprites))],
  hero: ["hero", "player", "character", "play as", "i am", "i'm", "be a", "be an", "make me", "turn me"],
  controls: ["control", "controls", "steer", "sideways", "side to side", "left and right", "freely", "any direction"],
  pace: ["pace", "speed", "fast", "faster", "fastest", "slow", "slower", "slowest", "quick", "quicker", "speed up", "slow down"],
  lives: ["life", "lives", "health", "die", "dies"],
  blaster: ["blaster", "shoot", "shoots", "shooting", "shooter", "shot", "laser", "gun", "blast", "fire at"],
  goal: ["goal", "win", "wins", "winning", "score", "points", "point", "survive", "seconds", "last", "until", "target"],
  groups: [
    "group", "enemy", "enemies", "obstacle", "pickup", "collect", "catch", "dodge", "avoid", "add", "remove",
    "more", "fewer", "less", "spawn", "thing", "monster", ...moves, ...contacts,
  ],
};

// A new game always gets these. The rest keep a blank game's values unless
// the request names them.
const essentials: readonly Part[] = ["title", "theme", "hero", "goal", "groups"];

// Verb stems that say what touching a named sprite does: "collects stars",
// "dodging sharks", "hearts that heal me".
const contactVerbs: Record<Contact, readonly string[]> = {
  hurt: ["dodg", "avoid", "shoot", "blast", "escap", "fight", "zap", "hurt", "kill"],
  point: ["collect", "catch", "eat", "grab", "gather", "pick[a-z]* up", "score", "point"],
  heal: ["heal"],
};
// How a request says a movement: "falling", "chases", "stay still".
const moveWords: Record<Move, string> = {
  still: "(?:stand|stay|sit|keep)[a-z]* still", drift: "drift[a-z]*", fall: "fall[a-z]*", patrol: "patrol[a-z]*",
  chase: "chas[a-z]*", flee: "flee[a-z]*", wander: "wander[a-z]*",
};
const numberWords = ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine"];
const removal = ["remove", "delete", "get rid of", "take away", "no more", "without"];
const replacement = ["into", "replace", "instead", "swap", "switch"];

export type Trend = "more" | "fewer";

/** What a request reaches and the values it names. */
export interface Scope {
  /** A request for a new game starts from a cleared board. */
  fresh: boolean;
  parts: readonly Part[];
  /** A title the request quotes, which is the only title it may set. */
  title?: string;
  themes: readonly Theme[];
  /** Movements the request names without tying them to a sprite. */
  moves: readonly Move[];
  /** Sprites the request names as the player: "my rocket", "I am a fish". */
  heroes: readonly Sprite[];
  /** Every other sprite it names, in the order it names them. */
  sprites: readonly Sprite[];
  move: Partial<Record<Sprite, Move>>;
  contact: Partial<Record<Sprite, Contact>>;
  count: Partial<Record<Sprite, number | Trend>>;
  pace?: "faster" | "slower";
  lives?: number | Trend;
  goal?: Goal;
  /** The request asks to take groups away. */
  removing: boolean;
  /** A sprite the request names takes the place of one on the board. */
  replacing: boolean;
}

const escape = (word: string) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// A sprite's name as a request writes it, one or many.
const plural = (word: string) =>
  word === "mouse" ? "(?:mouse|mice)"
  : word.endsWith("man") ? word.slice(0, -2) + "[ae]n"
  : word.endsWith("y") ? "(?:" + word + "|" + word.slice(0, -1) + "ies)"
  : word + "(?:e?s)?";
const whole = (pattern: string) => new RegExp("(?:^|[^a-z'])" + pattern + "(?![a-z'])");
// A word or phrase appears when it stands as whole words, plural or not.
const mentions = (text: string, word: string) => whole(escape(word) + "(?:e?s)?").test(text);

const counted = "(\\d+|" + numberWords.join("|") + ")";
// The number a pattern names, kept only when the game can hold it.
function pinned(text: string, pattern: string, [min, max]: readonly [number, number]) {
  const word = whole(pattern).exec(text)?.[1];
  const value = word === undefined ? undefined : numberWords.includes(word) ? numberWords.indexOf(word) + 1 : Number(word);
  return value !== undefined && value >= min && value <= max ? value : undefined;
}

// What touching a sprite does, when a verb beside it says so.
function contactOf(text: string, sprite: Sprite): Contact | undefined {
  const name = plural(sprite);
  return contacts.find((contact) => {
    const verb = "(?:" + contactVerbs[contact].join("|") + ")[a-z]*";
    return whole(verb + "\\s+(?:[a-z]+\\s+){0,2}" + name).test(text)
      || whole(name + "\\s+(?:that|which|who|to)\\s+(?:[a-z]+\\s+)?" + verb).test(text);
  });
}

// How a sprite moves, when a movement beside it says so: "falling
// asteroids", "the sharks chase me", "a ufo that chases me".
function moveOf(text: string, sprite: Sprite): Move | undefined {
  const name = plural(sprite);
  return moves.find((move) =>
    whole(moveWords[move] + "\\s+(?:[a-z]+\\s+)?" + name).test(text)
    || whole(name + "\\s+(?:(?:that|which|who)\\s+)?(?:[a-z]+\\s+)?" + moveWords[move]).test(text));
}

// How many of a sprite the request asks for: "three hearts", "more sharks".
function countOf(text: string, sprite: Sprite): number | Trend | undefined {
  const name = "(?:[a-z]+\\s+)?" + plural(sprite);
  const trend = whole("(more|fewer|less)\\s+" + name).exec(text)?.[1];
  return pinned(text, counted + "\\s+" + name, limits.count) ?? (trend === undefined ? undefined : trend === "more" ? "more" : "fewer");
}

const titlePattern = new RegExp("^[A-Za-z0-9][" + titleCharacters + "]{0," + (limits.title[1] - 1) + "}$");

/** The parts a request reaches and the values it names, read from its words. */
export function scope(request: string): Scope {
  // Straight apostrophes are left out: "I'm" and "it's" quote nothing.
  const quotes = /[“"‘]([^“”"‘’]+)[”"’]/g;
  const quoted = [...request.matchAll(quotes)].map((match) => match[1]!.trim()).find((name) => titlePattern.test(name));
  // A quoted name names nothing else: "Reef Run" asks for no reef.
  const text = request.replace(quotes, " ").toLowerCase();
  const fresh = /\bnew game\b/.test(text) || /\b(?:make|create|build|design|invent)\s+(?:me\s+)?an?\b[^.!?]*\bgame\b/.test(text);
  const heroes = spriteNames.filter((sprite) =>
    whole("(?:my|i am an?|i'm an?|play as an?|as an?|be an?|me into an?)\\s+" + sprite).test(text));
  // "A candy world" names a theme. Sprites are read without such phrases, so
  // "a candy game where I collect candy" still names the candy sprite.
  const things = text.replace(new RegExp("\\b(?:" + themeNames.join("|") + ")\\s+(?=(?:theme|background|backdrop|scene|world|setting|sky|game|land|level)\\b)", "g"), "");
  const sprites = spriteNames
    .map((sprite) => ({ sprite, at: things.search(whole(plural(sprite))) }))
    .filter(({ sprite, at }) => at >= 0 && !heroes.includes(sprite))
    .sort((a, b) => a.at - b.at)
    .map(({ sprite }) => sprite);
  // Harder is faster with fewer lives, and easier the reverse.
  const harder = ["harder", "difficult", "tougher", "challenging"].some((word) => mentions(text, word));
  const easier = ["easier", "simpler"].some((word) => mentions(text, word));
  const faster = harder || ["faster", "quicker", "speed up"].some((word) => mentions(text, word));
  const slower = easier || ["slower", "slow down"].some((word) => mentions(text, word));
  const trend = harder === easier ? undefined : harder ? "fewer" : "more";
  const themes = themeNames.filter((theme) => mentions(text, theme));
  const reached = parts.filter((part) =>
    named[part].some((word) => mentions(text, word))
    || (trend && (part === "pace" || part === "lives"))
    || (part === "hero" && heroes.length > 0)
    || (part === "groups" && sprites.length > 0));
  const titled = quoted !== undefined || reached.includes("title");
  // A request that names no part, such as "make it different", may change
  // any part but the title.
  const chosen = fresh
    ? parts.filter((part) => essentials.includes(part) || reached.includes(part))
    : reached.length ? reached : parts.filter((part) => part !== "title");
  const points = pinned(text, counted + "\\s+points?", limits.score);
  const seconds = pinned(text, counted + "\\s+seconds?", limits.survive);
  const lives = pinned(text, counted + "\\s+(?:extra\\s+)?(?:lives|life)", limits.lives);
  const bySprite = <T,>(make: (sprite: Sprite) => T | undefined) =>
    Object.fromEntries(sprites.flatMap((sprite) => {
      const value = make(sprite);
      return value === undefined ? [] : [[sprite, value]];
    }));
  return {
    fresh,
    parts: parts.filter((part) => chosen.includes(part) || (part === "title" && titled)),
    ...(quoted !== undefined && { title: quoted }),
    // "Candy" in a haunted game is a sprite, not a second theme.
    themes: open(themes, themes.filter((theme) => !(sprites as readonly string[]).includes(theme))),
    moves: moves.filter((move) => whole(moveWords[move]).test(text) && !sprites.some((sprite) => moveOf(text, sprite) === move)),
    move: bySprite((sprite) => moveOf(text, sprite)),
    heroes,
    sprites,
    contact: bySprite((sprite) => contactOf(text, sprite)),
    count: bySprite((sprite) => countOf(text, sprite)),
    ...(faster !== slower && { pace: faster ? "faster" : "slower" }),
    ...((lives ?? trend) !== undefined && { lives: lives ?? trend }),
    // A request that names both a score and a time names neither goal.
    ...(points !== undefined && seconds === undefined && { goal: { kind: "score", points } }),
    ...(seconds !== undefined && points === undefined && { goal: { kind: "survive", seconds } }),
    removing: removal.some((word) => mentions(text, word)),
    replacing: replacement.some((word) => mentions(text, word)),
  };
}

const literal = (text: string) => JSON.stringify(text);
const choice = (words: readonly (string | number)[]) => "(" + words.map((word) => literal(String(word))).join(" | ") + ")";
const numbers = ([min, max]: readonly [number, number]) => Array.from({ length: max - min + 1 }, (_, i) => min + i);
const goalLine = (goal: Goal) => (goal.kind === "score" ? "goal score " + goal.points : "goal survive " + goal.seconds);
const goals = [
  ...numbers(limits.score).map((points): Goal => ({ kind: "score", points })),
  ...numbers(limits.survive).map((seconds): Goal => ({ kind: "survive", seconds })),
];
// The values a request names, or every value when it names none.
const open = <T,>(all: readonly T[], named: readonly T[]) => (named.length ? named : all);
const besides = <T,>(values: readonly T[], current: T | undefined) => values.filter((value) => value !== current);

// [LAW:one-source-of-truth] What a request may write for one group's fields.
const movesFor = (reach: Scope, sprite: Sprite | undefined): readonly Move[] => {
  const named = sprite && reach.move[sprite];
  return named ? [named] : open(moves, reach.moves);
};
const contactsFor = (reach: Scope, sprite: Sprite | undefined): readonly Contact[] => {
  const named = sprite && reach.contact[sprite];
  return named ? [named] : contacts;
};
// The numbers a request names: one, more or fewer than now, or any.
function trending(all: readonly number[], named: number | Trend | undefined, current: number | undefined): readonly number[] {
  if (named === undefined) return all;
  if (typeof named === "number") return [named];
  return current === undefined ? all : all.filter((value) => (named === "more" ? value > current : value < current));
}
const countsFor = (reach: Scope, sprite: Sprite | undefined, current: number | undefined) =>
  trending(numbers(limits.count), sprite && reach.count[sprite], current);
// A whole new group of one sprite, or of any sprite, touching it doing one
// of the contacts given.
const newGroup = (reach: Scope, number: number, sprite: Sprite | undefined, touch: readonly Contact[]) =>
  literal("group " + number + " ") + (sprite ? literal(sprite) : "sprite") + ' " " ' + choice(movesFor(reach, sprite)) + ' " " '
  + choice(touch) + ' " " ' + choice(countsFor(reach, sprite, undefined));

// Rules for one or more of the slots, in order, each at most once. Its root
// is `<name>_0`. A slot is an expression for one item.
function ordered(name: string, slots: readonly string[], separator: string): string[] {
  const rule = (i: number) => name + "_" + i;
  return slots.map((slot, i) =>
    rule(i) + " ::= " + (i === slots.length - 1 ? slot : slot + " (" + literal(separator) + " " + rule(i + 1) + ")? | " + rule(i + 1)));
}
// [LAW:types-are-the-program] A new game is playable by construction. It is
// written whole, in the game's order, and a score goal comes only with a
// board that gives points: a group whose contact is point, or one that hurts
// with the blaster on to shoot it. The board has one group for each sprite
// the request names, or one to four of any.
function fresh(reach: Scope, settings: Record<Exclude<Part, "groups">, string[]>, rules: readonly string[]): Grammar {
  const named = reach.sprites.slice(0, limits.groups[1]);
  const sprites = named.length ? named : numbers(limits.groups).map(() => undefined);
  const last = sprites.length - 1;
  // Group i with its contact among those given, if any is left to it.
  const group = (i: number, touch: readonly Contact[]) => {
    const left = contactsFor(reach, sprites[i]).filter((contact) => touch.includes(contact));
    return left.length ? newGroup(reach, i + 1, sprites[i], left) : undefined;
  };
  // The groups after group i: all of them for named sprites, else any number.
  const rest = (i: number) => (i === last ? "" : named.length ? ' "\\n" any_' + (i + 1) : ' ("\\n" any_' + (i + 1) + ")?");
  const any = sprites.map((_, i) => "any_" + i + " ::= " + group(i, contacts) + rest(i));
  // Rules for a board where some group gives points, from the last group back.
  const scoring = (blaster: "on" | "off") => {
    const gives: readonly Contact[] = blaster === "on" ? ["point", "hurt"] : ["point"];
    const rules: string[] = [];
    let next: string | undefined;
    for (let i = last; i >= 0; i--) {
      const scores = group(i, gives);
      const other = group(i, contacts.filter((contact) => !gives.includes(contact)));
      const ways = [...(scores ? [scores + rest(i)] : []), ...(other && next ? [other + ' "\\n" ' + next] : [])];
      const name = "scoring_" + blaster + "_" + i;
      if (ways.length) rules.push(name + " ::= " + ways.join(" | "));
      next = ways.length ? name : undefined;
    }
    return { root: next, rules };
  };
  // A blaster the request does not reach stays off, as in a blank game.
  const blasters = settings.blaster.length ? (["on", "off"] as const) : (["off"] as const);
  const boards = blasters.map((blaster) => ({ blaster, ...scoring(blaster) }));
  const goalLines = (kind: Goal["kind"]) => (reach.goal ? [reach.goal] : goals).filter((goal) => goal.kind === kind).map(goalLine);
  const endings = boards.flatMap(({ blaster, root }) => {
    const head = settings.blaster.length ? literal("blaster " + blaster + "\n") + " " : "";
    const score = goalLines("score");
    const survive = goalLines("survive");
    return [
      ...(score.length && root ? [head + choice(score) + ' "\\n" ' + root] : []),
      ...(survive.length ? [head + choice(survive) + ' "\\n" any_0'] : []),
    ];
  });
  if (!endings.length) return { refusal: "Nothing in this game would give points. Ask for something to collect, or for a blaster to shoot what hurts." };
  const opening = (["title", "theme", "hero", "controls", "pace", "lives"] as const).flatMap((part) => settings[part]);
  return {
    grammar: [
      'root ::= "clear\\n" ' + opening.join(' "\\n" ') + ' "\\n" (' + endings.join(" | ") + ")",
      ...any,
      ...boards.flatMap((board) => board.rules),
      ...rules,
    ].join("\n"),
  };
}

/** The lines a request may write against a game, or why it has none. */
export type Grammar = { grammar: string } | { refusal: string };

// [LAW:types-are-the-program] The grammar admits exactly the lines that
// change this game in the parts the request reaches, to the values it names.
// A new game is written whole, in the game's order. A change writes each
// setting at most once, in that order, and only to a value the game does not
// already have, so a line that changes nothing cannot be written and a small
// model cannot fill its answer by copying the game it was shown.
export function grammar(reach: Scope, game: Game): Grammar {
  const reaches = (part: Part) => reach.parts.includes(part);
  const current = reach.fresh ? undefined : game;
  const pace = numbers(limits.pace).filter((pace) =>
    !current || !reach.pace || (reach.pace === "faster" ? pace > current.pace : pace < current.pace));
  // A setting's line for each value left to it, or none.
  const setting = (part: Part, lines: readonly string[]) => (reaches(part) && lines.length ? [choice(lines)] : []);
  const values = (part: Part, values: readonly (string | number)[]) => values.map((value) => part + " " + value);
  const settings: Record<Exclude<Part, "groups">, string[]> = {
    title: reaches("title") && reach.title === undefined ? ['"title " titletext'] : setting("title", besides(["title " + reach.title], current && "title " + current.title)),
    theme: setting("theme", values("theme", besides(open(themeNames, reach.themes), current?.theme))),
    hero: setting("hero", values("hero", besides(open(spriteNames, reach.heroes), current?.hero))),
    controls: setting("controls", values("controls", besides(controls, current?.controls))),
    pace: setting("pace", values("pace", besides(pace, current?.pace))),
    lives: setting("lives", values("lives", besides(trending(numbers(limits.lives), reach.lives, current?.lives), current?.lives))),
    blaster: setting("blaster", values("blaster", besides(["on", "off"], current && (current.blaster ? "on" : "off")))),
    goal: setting("goal", besides((reach.goal ? [reach.goal] : goals).map(goalLine), current && goalLine(current.goal))),
  };
  const rules = [
    // A name a model invents starts with a capital, as a title does.
    "titletext ::= [A-Z] [" + titleCharacters + "]{0," + (limits.title[1] - 1) + "}",
    "sprite ::= " + choice(spriteNames),
  ];

  if (reach.fresh) return fresh(reach, settings, rules);

  // A request that names sprites reaches only their groups. A sprite it names
  // that the board lacks arrives as a new group, or, when the request says
  // so ("turn the stars into coins"), takes a named group's place.
  const touched = game.groups.map((group, i) => ({ group, number: i + 1 }))
    .filter(({ group }) => !reach.sprites.length || reach.sprites.includes(group.sprite));
  const arriving = reach.sprites.filter((sprite) => !game.groups.some((group) => group.sprite === sprite));
  const replacements = reach.sprites.length ? arriving : spriteNames;
  const room = game.groups.length < limits.groups[1] && !reach.replacing && (!reach.sprites.length || arriving.length > 0);
  // A group's fields the request names are the only ones it changes: "make
  // the sharks chase me" changes how they move. A request that names none,
  // such as "change the sharks", may change any.
  const fields = (group: Group) => {
    const all = [
      { named: reach.replacing && arriving.length > 0, values: reach.sprites.length && !reach.replacing ? [] : besides(replacements, group.sprite) },
      { named: reach.move[group.sprite] !== undefined || reach.moves.length > 0, values: besides(movesFor(reach, group.sprite), group.move) },
      { named: reach.contact[group.sprite] !== undefined, values: besides(contactsFor(reach, group.sprite), group.contact) },
      { named: reach.count[group.sprite] !== undefined, values: besides(countsFor(reach, group.sprite, group.count), group.count) },
    ];
    return (all.some((field) => field.named) ? all.filter((field) => field.named) : all)
      .filter(({ values }) => values.length).map(({ values }) => choice(values));
  };
  const changed = touched.filter(({ group }) => fields(group).length);
  const groupRules = reaches("groups") && !reach.removing
    ? changed.flatMap(({ group, number }) => ordered("group" + number, fields(group), " "))
    : [];
  const groups = !reaches("groups") ? []
    : reach.removing
      // From the last group back, so each number still names the group it
      // named in the game Qwen was shown.
      ? touched.toReversed().map(({ number }) => literal("remove group " + number))
      : [
        ...changed.map(({ number }) => literal("group " + number + " ") + " group" + number + "_0"),
        ...(room ? ["(" + (arriving.length ? arriving : [undefined]).map((sprite) => newGroup(reach, game.groups.length + 1, sprite, contactsFor(reach, sprite))).join(" | ") + ")"] : []),
      ];
  const slots = parts.flatMap((part) => (part === "groups" ? groups : settings[part]));
  if (!slots.length) {
    return {
      refusal: reach.removing && reaches("groups") ? "The game has no " + reach.sprites.join(" or ") + " to remove."
        : arriving.length && game.groups.length >= limits.groups[1]
          ? "The board already has " + limits.groups[1] + " groups, the most it holds. Ask to remove one first."
          : "The game already has everything this request asks for.",
    };
  }
  return { grammar: ["root ::= line_0", ...ordered("line", slots, "\n"), ...groupRules, ...rules].join("\n") };
}

const syntax: Record<Part, string> = {
  title: "title, then the game's name",
  theme: "theme THEME: the backdrop, one of " + themeNames.join(", "),
  hero: "hero SPRITE: what the player moves",
  controls: "controls free or controls sideways: sideways keeps the hero on the bottom row",
  pace: "pace 1-5: how fast everything else moves",
  lives: "lives 1-5",
  blaster: "blaster on or off: Space fires, and blasting something that hurts scores a point",
  goal: "goal score N: win at N points, or goal survive N: win after N seconds",
  groups: [
    "group N SPRITE MOVE CONTACT COUNT: things on the board. A new group takes the next number.",
    "MOVE is " + moves.join(", ") + ". CONTACT is what touching one does: " + contacts.join(", ") + ". COUNT is 1-9.",
    "group N FIELD changes one field of group N. remove group N removes it.",
  ].join("\n"),
};

const instructions = [
  "You change a small arcade game. The game is a list of settings, one per line.",
  "Write only the settings the request changes, one per line, and nothing else. Settings you leave out keep their values.",
].join("\n");

/** One inference for a request, or why the game cannot take it. */
export type Plan = { scope: Scope } & ({ inference: InferenceRequest } | { refusal: string });

/** One inference: the request and the game in, the lines that change it out. */
export function editRequest(request: string, game: Game): Plan {
  const reach = scope(request);
  const lines = grammar(reach, game);
  if ("refusal" in lines) return { scope: reach, refusal: lines.refusal };
  const needsSprites = reach.parts.includes("hero") || reach.parts.includes("groups");
  return {
    scope: reach,
    inference: {
      system: [
        instructions,
        ...(reach.fresh ? ["Start with clear, then write the new game with at least one group."] : []),
        ...reach.parts.map((part) => syntax[part]),
        ...(needsSprites ? ["SPRITE is one of " + spriteNames.join(", ") + "."] : []),
      ].join("\n"),
      // A new game is written from nothing, so the old one is left out.
      user: (reach.fresh ? "" : "Game:\n" + describe(game) + "\n") + "Request: " + request,
      grammar: lines.grammar,
      max: reach.fresh ? 200 : 160,
    },
  };
}
