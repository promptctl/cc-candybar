// An Arcade game is a short list of settings, one per line. A saved game is
// those lines applied to a blank game, and an edit is more lines applied to
// the current one, so a request changes only the settings it names.
// [LAW:one-source-of-truth] The service checks, the player, the editor and
// Qwen's decoding grammar all read this vocabulary.

/** The art a hero or a group can use, by the name a request uses for it. */
export const sprites = /** @type {const} */ ({
  rocket: "🚀", ufo: "🛸", asteroid: "🪨", star: "⭐", planet: "🪐", alien: "👾", comet: "☄️",
  fish: "🐠", shark: "🦈", octopus: "🐙", crab: "🦀", bubble: "🫧", shell: "🐚", jellyfish: "🪼",
  ghost: "👻", pumpkin: "🎃", bat: "🦇", candy: "🍬", skull: "💀",
  cat: "🐱", mouse: "🐭", cheese: "🧀", dog: "🐶", bone: "🦴",
  bee: "🐝", flower: "🌸", frog: "🐸", fly: "🪰", butterfly: "🦋", mushroom: "🍄",
  dragon: "🐉", fire: "🔥", knight: "🤺", gem: "💎", coin: "🪙", heart: "❤️",
  bomb: "💣", robot: "🤖", bolt: "⚡", apple: "🍎", worm: "🪱", car: "🚗", cone: "🚧",
  penguin: "🐧", snowflake: "❄️", snowman: "⛄",
});

/** Each theme's sky, from top to bottom, and the colour of its text. */
export const themes = /** @type {const} */ ({
  space: { sky: ["#070b24", "#25124a"], ink: "#e9e4ff" },
  reef: { sky: ["#38c3d6", "#0b4f7a"], ink: "#f2fdff" },
  forest: { sky: ["#bfe6a8", "#3d7a3a"], ink: "#132c10" },
  night: { sky: ["#151a3a", "#3a2f63"], ink: "#f4efff" },
  desert: { sky: ["#ffd9a0", "#d9874a"], ink: "#3a1d08" },
  snow: { sky: ["#eef6ff", "#a9c6e8"], ink: "#16304d" },
  candy: { sky: ["#ffd1ec", "#b38cff"], ink: "#3b1640" },
  haunted: { sky: ["#2b1d33", "#5b2b3f"], ink: "#ffe9c7" },
});

// How a group's members move. The simulation gives each its behaviour.
export const moves = /** @type {const} */ (["still", "drift", "fall", "patrol", "chase", "flee", "wander"]);
// What touching a group's member does to the hero.
export const contacts = /** @type {const} */ (["hurt", "point", "heal"]);
// free: the hero moves in any direction. sideways: it slides along the
// bottom and its blaster fires up.
export const controls = /** @type {const} */ (["free", "sideways"]);

/** The inclusive bounds of every number a game holds. */
export const limits = /** @type {const} */ ({
  pace: [1, 5],
  lives: [1, 5],
  count: [1, 9],
  groups: [1, 4],
  score: [1, 99],
  survive: [5, 99],
  title: [1, 24],
});

/**
 * @typedef {keyof typeof sprites} Sprite
 * @typedef {keyof typeof themes} Theme
 * @typedef {(typeof moves)[number]} Move
 * @typedef {(typeof contacts)[number]} Contact
 * @typedef {(typeof controls)[number]} Control
 * @typedef {{ sprite: Sprite, move: Move, contact: Contact, count: number }} Group
 * @typedef {{ kind: "score", points: number } | { kind: "survive", seconds: number }} Goal
 * @typedef {{
 *   title: string,
 *   theme: Theme,
 *   hero: Sprite,
 *   controls: Control,
 *   pace: number,
 *   lives: number,
 *   blaster: boolean,
 *   goal: Goal,
 *   groups: Group[],
 * }} Game
 */

// A title is plain words, so it is safe as page text and as one line.
export const titleCharacters = "A-Za-z0-9 '!?-";
const titlePattern = new RegExp(
  "^[A-Za-z0-9][" + titleCharacters + "]{" + (limits.title[0] - 1) + "," + (limits.title[1] - 1) + "}$",
);

/** @type {Game} */
const blank = {
  title: "Untitled",
  theme: "night",
  hero: "cat",
  controls: "free",
  pace: 3,
  lives: 3,
  blaster: false,
  goal: { kind: "score", points: 10 },
  groups: [],
};

/**
 * @template {string} T
 * @param {readonly T[]} words @param {string | undefined} word @param {string} what
 * @returns {T}
 */
function oneOf(words, word, what) {
  const found = words.find((candidate) => candidate === word);
  if (!found) throw new Error(what + " must be one of " + words.join(", ") + ", not " + JSON.stringify(word ?? "") + ".");
  return found;
}

/** @param {string | undefined} word @param {readonly [number, number]} range @param {string} what */
function number(word, [min, max], what) {
  if (!word || !/^[1-9]\d*$/.test(word) || Number(word) < min || Number(word) > max)
    throw new Error(what + " must be a whole number from " + min + " to " + max + ", not " + JSON.stringify(word ?? "") + ".");
  return Number(word);
}

/** @param {readonly string[]} rest @param {string} line */
function done(rest, line) {
  if (rest.length) throw new Error("Unexpected " + JSON.stringify(rest.join(" ")) + " in " + JSON.stringify(line) + ".");
}

const spriteNames = /** @type {Sprite[]} */ (Object.keys(sprites));
const themeNames = /** @type {Theme[]} */ (Object.keys(themes));

/**
 * One group's fields, in any subset, read by which vocabulary each word
 * belongs to. The vocabularies share no word.
 * @param {string[]} words @param {string} line
 * @returns {Partial<Group>}
 */
function groupFields(words, line) {
  /** @type {Partial<Group>} */
  const fields = {};
  for (const word of words) {
    const field = spriteNames.includes(/** @type {Sprite} */ (word)) ? "sprite"
      : moves.includes(/** @type {Move} */ (word)) ? "move"
      : contacts.includes(/** @type {Contact} */ (word)) ? "contact"
      : /^\d+$/.test(word) ? "count"
      : undefined;
    if (!field) throw new Error(JSON.stringify(word) + " in " + JSON.stringify(line) + " is no sprite, movement, contact or count.");
    if (field in fields) throw new Error(JSON.stringify(line) + " gives the group two of the same field.");
    if (field === "count") fields.count = number(word, limits.count, "A group's count");
    else Object.assign(fields, { [field]: word });
  }
  if (!words.length) throw new Error(JSON.stringify(line) + " changes nothing. Name a sprite, movement, contact or count.");
  return fields;
}

// [LAW:parse-dont-validate] Each line becomes the game it leaves, or fails
// naming the line. Groups are numbered from 1 in board order, so a group one
// past the last is a new group and needs every field.
/** @param {Game} game @param {string} line @returns {Game} */
function apply(game, line) {
  const [keyword, ...rest] = line.trim().split(/ +/);
  switch (keyword) {
    case "clear":
      done(rest, line);
      return blank;
    case "title": {
      const title = line.trim().slice("title".length).trim();
      if (!titlePattern.test(title))
        throw new Error("A title is 1 to " + limits.title[1] + " letters, digits, spaces or ' ! ? -, not " + JSON.stringify(title) + ".");
      return { ...game, title };
    }
    case "theme":
      done(rest.slice(1), line);
      return { ...game, theme: oneOf(themeNames, rest[0], "A theme") };
    case "hero":
      done(rest.slice(1), line);
      return { ...game, hero: oneOf(spriteNames, rest[0], "The hero") };
    case "controls":
      done(rest.slice(1), line);
      return { ...game, controls: oneOf(controls, rest[0], "Controls") };
    case "pace":
      done(rest.slice(1), line);
      return { ...game, pace: number(rest[0], limits.pace, "Pace") };
    case "lives":
      done(rest.slice(1), line);
      return { ...game, lives: number(rest[0], limits.lives, "Lives") };
    case "blaster":
      done(rest.slice(1), line);
      return { ...game, blaster: oneOf(["on", "off"], rest[0], "The blaster") === "on" };
    case "goal": {
      done(rest.slice(2), line);
      const kind = oneOf(["score", "survive"], rest[0], "A goal");
      return {
        ...game,
        goal: kind === "score"
          ? { kind, points: number(rest[1], limits.score, "A score goal") }
          : { kind, seconds: number(rest[1], limits.survive, "A survival goal") },
      };
    }
    case "group": {
      const index = number(rest[0], limits.groups, "A group number") - 1;
      const fields = groupFields(rest.slice(1), line);
      const existing = game.groups[index];
      if (existing) return { ...game, groups: game.groups.with(index, { ...existing, ...fields }) };
      if (index !== game.groups.length)
        throw new Error("There is no group " + (index + 1) + ". The next new group is group " + (game.groups.length + 1) + ".");
      const { sprite, move, contact, count } = fields;
      if (!sprite || !move || !contact || !count)
        throw new Error("New group " + (index + 1) + " needs a sprite, a movement, a contact and a count.");
      return { ...game, groups: [...game.groups, { sprite, move, contact, count }] };
    }
    case "remove": {
      done(rest.slice(2), line);
      oneOf(["group"], rest[0], "Remove");
      const index = number(rest[1], limits.groups, "A group number") - 1;
      if (!game.groups[index]) throw new Error("There is no group " + (index + 1) + " to remove.");
      return { ...game, groups: game.groups.toSpliced(index, 1) };
    }
    default:
      throw new Error(JSON.stringify(line.trim()) + " is not a game setting.");
  }
}

// [LAW:single-enforcer] What makes a game playable, checked once for every
// saved game and every edit, after the whole edit has applied.
/** @param {Game} game @returns {string[]} */
export function problems(game) {
  const blastable = game.blaster && game.groups.some((group) => group.contact === "hurt");
  const pointed = game.groups.some((group) => group.contact === "point");
  return [
    ...(game.groups.length ? [] : ["The board is empty. Add a group."]),
    ...(game.goal.kind === "score" && !pointed && !blastable
      ? ["Nothing gives points, so the score goal can't be reached. Add a group whose contact is point, or turn the blaster on with something that hurts."]
      : []),
  ];
}

/**
 * Applies lines to a game as one change: every line applies and the result
 * is playable, or the game is unchanged and the error says why.
 * @param {Game} game @param {string} text
 */
export function edit(game, text) {
  const lines = text.split("\n").filter((line) => line.trim());
  if (!lines.length) throw new Error("No game settings to apply.");
  const next = lines.reduce(apply, game);
  const found = problems(next);
  if (found.length) throw new Error(found.join(" "));
  return next;
}

/** A saved game: its lines applied to a blank game. @param {string} text */
export const parseGame = (text) => edit(blank, text);

/** @param {Group} group @param {number} index */
export const groupLine = (group, index) =>
  ["group", index + 1, group.sprite, group.move, group.contact, group.count].join(" ");

/**
 * The game's lines in canonical order. Reading them back gives the same game.
 * @param {Game} game
 */
export function describe(game) {
  return [
    "title " + game.title,
    "theme " + game.theme,
    "hero " + game.hero,
    "controls " + game.controls,
    "pace " + game.pace,
    "lives " + game.lives,
    "blaster " + (game.blaster ? "on" : "off"),
    "goal " + (game.goal.kind === "score" ? "score " + game.goal.points : "survive " + game.goal.seconds),
    ...game.groups.map(groupLine),
  ].join("\n");
}

// The kit serves this beside the page. The page names it relative to itself,
// so an unzipped index.html also plays opened straight from disk.
export const player = "arcade.js";
export const gameBlock = "game";

// [LAW:one-source-of-truth] The saved page is compiled from the game and
// carries its lines as an inert data block, so the editor, Undo, the checks
// and the download all hold the one index.html.
/** @param {Game} game */
export function compile(game) {
  return `<!doctype html>
<title>${game.title}</title>
<link rel="stylesheet" href="poster.css">
<script src="${player}" defer></script>
<body lang="en" data-theme="${game.theme}">
  <main class="arcade" aria-label="${game.title}">
    <p class="arcade-loading">Loading ${player}…</p>
    <script type="text/plain" id="${gameBlock}">
${describe(game)}
    </script>
  </main>
</body>
`;
}

// The board, its HUD and controls. Each theme's sky and ink come from its row.
export const styles = `* { box-sizing: border-box; }
[hidden] { display: none !important; }
body {
  margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 2vmin;
  font-family: system-ui, sans-serif; color: var(--ink); background: var(--ground);
}
${Object.entries(themes)
  .map(([name, { sky, ink }]) => `[data-theme="${name}"] { --sky: linear-gradient(${sky[0]}, ${sky[1]}); --ink: ${ink}; --ground: ${sky[1]}; }`)
  .join("\n")}
/* The board, its HUD and its controls fit the frame, wide or short. */
.arcade { width: min(96vw, calc((100vh - 4vmin - 6em) * 1.6)); display: grid; gap: .6em; }
.arcade-hud, .arcade-controls { display: flex; gap: .8em; align-items: center; flex-wrap: wrap; font-weight: 700; font-size: clamp(11px, 2.4vw, 16px); }
.arcade-hud b { font-size: 1.2em; margin-right: auto; }
.arcade-board {
  position: relative; overflow: hidden; aspect-ratio: 16 / 10; border-radius: 12px; touch-action: none; user-select: none;
  container-type: inline-size;
  background: var(--sky); box-shadow: inset 0 0 0 2px #ffffff33, 0 .6em 1.6em -0.6em #0008; outline-offset: 3px;
}
.arcade-board[data-hurt] { box-shadow: inset 0 0 0 6px #ff4b5c, 0 .6em 1.6em -0.6em #0008; }
.arcade-sprite, .arcade-pop {
  position: absolute; translate: -50% -50%; line-height: 1; font-size: clamp(10px, 4.5cqi, 40px); pointer-events: none;
}
.arcade-sprite[data-blink] { opacity: .35; }
.arcade-shot { position: absolute; translate: -50% -50%; width: .5em; height: .5em; border-radius: 50%; background: #fff6a8; box-shadow: 0 0 .5em #ffe14d; }
.arcade-pop { font-size: clamp(9px, 2.6cqi, 20px); font-weight: 800; color: var(--ink); text-shadow: 0 1px 3px #000a; }
.arcade-overlay { position: absolute; inset: 0; display: grid; place-content: center; text-align: center; gap: .4em; background: #0006; color: #fff; font-weight: 800; font-size: clamp(12px, 3.6cqi, 28px); }
.arcade-overlay small { font-weight: 600; font-size: .55em; opacity: .9; }
.arcade-controls button {
  font: inherit; padding: .45em 1.1em; border: 0; border-radius: 2em; cursor: pointer; background: var(--ink); color: var(--ground);
}
.arcade-loading { font-weight: 700; }
`;
