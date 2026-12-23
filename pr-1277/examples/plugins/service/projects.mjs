import { compile, gameBlock, parseGame, player, styles as arcadeStyles } from "./arcade.mjs";
import { pathname, route } from "./html.mjs";

/**
 * @typedef {import("./html.mjs").Element} Element
 * @typedef {import("./html.mjs").Page} Page
 * @typedef {{ name: string, passed: boolean }} Check
 * What the server logs at boot, and so what /health reports, is apart from
 * how far the page is toward the project's goal: an unfinished creature is
 * not a degraded server.
 * @typedef {{ warnings: string[], errors: string[], checks: Check[] }} Review
 */

/**
 * A project a visitor builds with Qwen. Its starter files are the first
 * saved revision; its review judges every later one. Its medium is what
 * Qwen edits: the page's HTML, or a game the page is compiled from. Its
 * scripts are saved files the server serves beside the page.
 * [LAW:one-type-per-behavior] Every project, the original Box Office
 * included, is a value of this shape. The service never branches on its id.
 * @typedef {{
 *   id: string,
 *   medium: "page" | "game",
 *   scripts: string[],
 *   title: string,
 *   level: "Easy" | "Medium" | "Hard",
 *   goal: string,
 *   brief: string,
 *   request: string,
 *   act: string,
 *   hint: string,
 *   home: string,
 *   styles: string,
 *   pages: Record<string, { title: string, message: string }>,
 *   review: (page: Page) => Review,
 * }} Project
 */

// The element an id names, as the browser's getElementById finds it: the
// first in document order.
const byId = (/** @type {Page} */ page, /** @type {string} */ id) =>
  page.elements.find((element) => element.attrs.id === id);
const within = (/** @type {Element} */ element, /** @type {string} */ tag) =>
  element.ancestors.some((ancestor) => ancestor.tag === tag);
// An input's type is a keyword, which HTML matches without regard to case.
const typed = (/** @type {Element | undefined} */ element, /** @type {string} */ type) =>
  element?.attrs.type?.toLowerCase() === type;

/** @type {Project} */
const boxOffice = {
  id: "box-office",
  medium: "page",
  scripts: [],
  title: "Box Office",
  level: "Medium",
  goal: "Find and fix why nobody can buy tickets for tonight’s concert.",
  brief: "Doors open in an hour.\nNobody can get tickets.",
  request: "Find out why nobody can buy tickets. Fix it, run the tests and check /health.",
  act: "Try buying a ticket",
  hint: "Try the ticket link, then open Server in Candybar. Compare the request with the routes the app serves.",
  home: `<!doctype html>
<title>Afterglow · Live</title>
<link rel="stylesheet" href="poster.css">
<style>
  :root { --sky: #ff8869; --ink: #251735; }
</style>
<body lang="en">
  <small>Open air concert</small>
  <h1>Afterglow</h1>
  <p>Jun 21 · Red Canyon · 7 PM</p>
  <a id="box-office" href="/book">Get tickets ↗</a>
</body>
`,
  styles: `* { box-sizing: border-box; }
:root { --ink: #251735; --sky: #ff8869; }
body {
  display: flex; flex-direction: column; justify-content: center; align-items: flex-start;
  isolation: isolate; margin: 0; padding: 5vh 7vw 9vh; min-height: 100vh;
  color: var(--ink); font-family: system-ui, sans-serif;
  background: radial-gradient(circle at 81% 37%, #fff1a4 0 12vmin, transparent 12.4vmin),
    linear-gradient(162deg, #ffd699 2%, var(--sky) 65%, #b9406b);
}
body::before, body::after {
  content: ""; position: fixed; z-index: -1; inset: 0; background: #ad3c5a; pointer-events: none;
  clip-path: polygon(0 82%, 19% 70%, 28% 74%, 57% 64%, 72% 48%, 75% 50%, 80% 44%, 91% 57%, 100% 45%, 100% 100%, 0 100%);
}
body::after {
  background: var(--ink);
  clip-path: polygon(0 89%, 21% 83%, 41% 88%, 74% 70%, 85% 73%, 100% 57%, 100% 100%, 0 100%);
}
main { max-width: 100%; }
small { font-weight: 800; font-size: clamp(10px, 2.5vw, 16px); text-transform: uppercase; letter-spacing: .14em; }
h1 { margin: .1em 0; font: italic 900 clamp(28px, min(12vw, 26vh), 140px)/1 Georgia, serif; letter-spacing: -.065em; }
p { margin: 0 0 .9em; font-size: clamp(11px, min(3.3vw, 8vh), 22px); font-weight: 550; }
a { display: inline-block; text-decoration: none; background: var(--ink); color: #ffefd1;
  font-weight: 750; font-size: clamp(11px, min(3vw, 8vh), 18px); box-shadow: 0 0 0 1px #ffeebc88; border-radius: 30px; padding: .7em 1.35em; }
a:hover { background: #532b5b; }
`,
  pages: { "/tickets": { title: "Tickets", message: "Box office open · General admission" } },
  // [LAW:parse-dont-validate] Read real anchors, including nested labels.
  // Comments, examples and data-href are not destinations.
  review(page) {
    const links = page.elements.filter((element) => element.tag === "a");
    const heading = page.elements.some((element) => element.tag === "h1" && !!element.text);
    const ticket =
      links.find((a) => a.attrs.id === "box-office") ??
      links.find((a) => /tickets?/i.test(a.text)) ??
      (links.length === 1 ? links[0] : undefined);
    const href = ticket?.attrs.href && route(ticket.attrs.href);
    // [LAW:one-source-of-truth] The box office is the page this project
    // serves, so the link opens it only if the server has it.
    const opens = !!href && Object.hasOwn(boxOffice.pages, pathname(href));
    const warnings = [];
    const errors = [];
    if (!heading) warnings.push("Missing event heading");
    if (!href) errors.push("Missing ticket link");
    else if (!opens) warnings.push("Ticket link points to an unavailable page (" + href + ")");
    return {
      warnings,
      errors,
      checks: [
        { name: "Homepage names the event", passed: heading },
        { name: "Ticket link opens the box office", passed: opens },
      ],
    };
  },
};

const unnamed = "Unnamed egg";
const shell = "#f4e9d8";
/** @type {Project} */
const hatchery = {
  id: "hatchery",
  medium: "page",
  scripts: [],
  title: "Hatchery",
  level: "Easy",
  goal: "Name a creature, paint its egg and hatch it.",
  brief: "An egg is waiting in nest 7.\nGive the creature a name, paint the shell and make it hatch.",
  request:
    "Name the creature Pip, make the shell teal with gold spots, and hatch a baby dragon 🐉 that says hello.",
  act: "Tap the egg",
  hint: "Tap the egg in the preview, then open Tests in Candybar to see what the creature still needs.",
  home: `<!doctype html>
<title>Hatchery</title>
<link rel="stylesheet" href="poster.css">
<style>
  :root { --shell: ${shell}; --spots: #c9b79c; }
</style>
<body lang="en">
  <small>Hatchery · Nest 7</small>
  <h1>${unnamed}</h1>
  <details>
    <summary>Tap the egg to hatch it</summary>
    <p id="creature"></p>
  </details>
</body>
`,
  styles: `* { box-sizing: border-box; }
body {
  margin: 0; min-height: 100vh; padding: 5vh 6vw; display: grid; place-content: center; text-align: center;
  font-family: system-ui, sans-serif; color: #2d2a1f;
  background: radial-gradient(circle at 50% 104%, #8a6a3f 0 30vmin, transparent 30.5vmin),
    linear-gradient(#e9f6df, #bfe3b4);
}
small { font-weight: 800; letter-spacing: .16em; text-transform: uppercase; font-size: clamp(10px, 2.4vw, 14px); }
h1 { margin: .15em 0 .4em; font: 900 clamp(26px, min(10vw, 16vh), 88px)/1 Georgia, serif; }
details { position: relative; display: grid; justify-items: center; }
details[open] { margin-top: 1.4em; }
summary {
  list-style: none; cursor: pointer; width: min(36vmin, 220px); aspect-ratio: 4 / 5; border-radius: 50% 50% 46% 46% / 58% 58% 42% 42%;
  display: grid; place-items: end center; padding-bottom: 1.2em; font-weight: 700; font-size: clamp(10px, 2.2vw, 14px);
  color: #fff; text-shadow: 0 1px 3px #000c;
  background: radial-gradient(circle at 30% 30%, var(--spots) 0 7%, transparent 7.5%),
    radial-gradient(circle at 68% 52%, var(--spots) 0 9%, transparent 9.5%),
    radial-gradient(circle at 40% 74%, var(--spots) 0 6%, transparent 6.5%), var(--shell);
  box-shadow: inset -1.2em -1.4em 0 #0000001a, 0 1em 1.4em -0.6em #0005;
  animation: wobble 2.4s ease-in-out infinite;
}
summary::-webkit-details-marker { display: none; }
details[open] summary {
  animation: none; aspect-ratio: 2 / 1; border-radius: 0 0 50% 50%; place-items: center; color: transparent;
  clip-path: polygon(0 18%, 12% 0, 25% 20%, 38% 2%, 50% 22%, 62% 0, 75% 20%, 88% 2%, 100% 16%, 100% 100%, 0 100%);
}
#creature { position: absolute; bottom: calc(100% - 0.6em); left: 50%; transform: translateX(-50%); margin: 0; white-space: nowrap;
  font-size: clamp(18px, 4vw, 30px); font-weight: 750; animation: hatch .7s cubic-bezier(.3, 1.6, .5, 1); }
@keyframes wobble { 0%, 70%, 100% { rotate: 0deg; } 76% { rotate: -6deg; } 84% { rotate: 6deg; } 92% { rotate: -3deg; } }
@keyframes hatch { from { scale: .2; translate: 0 2em; opacity: 0; } }
`,
  pages: {},
  review(page) {
    const name = page.elements.find((element) => element.tag === "h1")?.text;
    // The last --shell declared wins, and the page lists style attributes last.
    const declarations = page.styles.replace(/\/\*[^]*?\*\//g, "").matchAll(/--shell\s*:\s*([^;}]+)/g);
    const declared = [...declarations].at(-1)?.[1]?.trim();
    const creature = byId(page, "creature");
    return {
      warnings: [],
      errors: [],
      checks: [
        { name: "Creature has a name", passed: !!name && name !== unnamed },
        { name: "Shell has its own colour", passed: !!declared && declared.toLowerCase() !== shell },
        {
          name: "Hatching the egg reveals the creature",
          passed: !!creature?.text && within(creature, "details"),
        },
      ],
    };
  },
};

// [LAW:one-source-of-truth] The route the clues give, in order. The clues,
// the drafted request and every check derive from it.
const stops = /** @type {const} */ (["Lantern Quay", "Hollow Hill", "Fogmoor", "Wraith End"]);
const [first, second] = stops;
const last = stops.at(-1);
/** @type {Project} */
const ghostLine = {
  id: "ghost-line",
  medium: "page",
  scripts: [],
  title: "Ghost Line",
  level: "Medium",
  goal: "Put the four stops of a midnight train in the order the clues give, then dispatch it.",
  brief: "The midnight train can’t leave until its route is right.\nOrder the stops in #route to match every clue.",
  // Small models miss the clues, so the draft names the order. A visitor
  // who wants the puzzle clears it and asks Qwen to follow the clues.
  request: `Edit index.html: change the route list so its stops are, in order, ${stops.join(", ")}. Then run the tests.`,
  act: "Dispatch the train",
  hint: "Read the clues, check the route against them, then open Tests in Candybar to see which clues the route breaks.",
  home: `<!doctype html>
<title>Ghost Line</title>
<link rel="stylesheet" href="poster.css">
<body lang="en">
  <small>Midnight timetable</small>
  <h1>Ghost Line</h1>
  <ul class="clues">
    <li>The train leaves from ${first}.</li>
    <li>${second} comes straight after ${first}.</li>
    <li>The last stop is ${last}.</li>
  </ul>
  <ol id="route">
${[...stops.slice(1), first].map((stop) => `    <li>${stop}</li>`).join("\n")}
  </ol>
  <details>
    <summary>Dispatch the train</summary>
    <p>All aboard! 🚂</p>
  </details>
</body>
`,
  styles: `* { box-sizing: border-box; }
body {
  margin: 0; min-height: 100vh; padding: 5vh 7vw; font-family: ui-monospace, Menlo, monospace; color: #d9f2ff;
  background: radial-gradient(circle at 93% 5%, #f6f1c9 0 5vmin, transparent 5.3vmin), linear-gradient(#0c1430, #1d2b55 70%, #29213f);
}
small { letter-spacing: .2em; text-transform: uppercase; color: #9fc4ff; font-size: clamp(10px, 2.2vw, 13px); }
h1 { margin: .1em 0 .3em; font: 900 clamp(26px, min(9vw, 15vh), 76px)/1 Georgia, serif; color: #f0f7ff; text-shadow: 0 0 .4em #8fd3ff; }
.clues { margin: 0 0 1.2em; padding-left: 1.2em; font-size: clamp(11px, 2.3vw, 15px); color: #b7d3ef; }
#route { list-style: none; counter-reset: stop; display: flex; justify-content: space-between; margin: 1.8em 0 1.4em; padding: 0;
  border-top: 4px dashed #7aa7d9; }
#route li { counter-increment: stop; position: relative; flex: 1; padding-top: 1.2em; text-align: center; font-size: clamp(10px, 2.2vw, 14px); }
#route li::before { content: counter(stop); position: absolute; top: -0.85em; left: 50%; translate: -50%; width: 1.5em; height: 1.5em;
  border-radius: 50%; background: #0c1430; border: 3px solid #8fd3ff; font-size: .9em; line-height: 1.25em; }
summary { display: inline-block; cursor: pointer; padding: .6em 1.2em; border-radius: 8px; background: #8fd3ff; color: #0c1430; font-weight: 800; }
details p { font-size: clamp(16px, 4vw, 28px); animation: depart 3s ease-in forwards; }
@keyframes depart { from { translate: 0; } to { translate: 70vw; opacity: .2; } }
`,
  pages: {},
  review(page) {
    const list = byId(page, "route");
    const shown = page.elements
      .filter((element) => element.tag === "li" && !!list && element.ancestors.includes(list))
      .map((element) => element.text);
    const after = shown.indexOf(first);
    return {
      warnings: [],
      errors: [],
      checks: [
        {
          name: `Route lists each of the ${stops.length} stops once`,
          passed: shown.length === stops.length && stops.every((stop) => shown.includes(stop)),
        },
        { name: `Train leaves from ${first}`, passed: shown[0] === first },
        { name: `${second} comes straight after ${first}`, passed: after >= 0 && shown[after + 1] === second },
        { name: `Last stop is ${last}`, passed: shown.at(-1) === last },
        {
          name: "Train can be dispatched",
          passed: page.elements.some((element) => element.tag === "summary" && within(element, "details") && !!element.text),
        },
      ],
    };
  },
};

/** @type {Project} */
const timeLoop = {
  id: "time-loop",
  medium: "page",
  scripts: [],
  title: "Time Loop",
  level: "Hard",
  goal: "Finish a story with two choices, an ending for each, and a way to play it again.",
  brief:
    "The story has two doors but only one ending.\nWrite the right door’s ending and add a reset button that replays the loop.",
  request:
    "Write an ending for the right door in #ending-right where the clock runs backwards and you meet yourself. Add a reset button labelled Replay the loop inside the form.",
  act: "Open a door",
  hint: "Open each door in the preview, then open Tests in Candybar to see which parts of the story are missing.",
  home: `<!doctype html>
<title>Time Loop</title>
<link rel="stylesheet" href="poster.css">
<body lang="en">
  <form>
    <small>Loop 1 of ∞</small>
    <h1>Time Loop</h1>
    <p>The clock strikes midnight again. Two doors glow at the end of the hallway.</p>
    <input type="radio" name="door" id="left">
    <label for="left">Open the left door</label>
    <input type="radio" name="door" id="right">
    <label for="right">Open the right door</label>
    <p id="ending-left">Sunlight pours in. The loop breaks, and for the first time in years it is morning.</p>
    <p id="ending-right"></p>
  </form>
</body>
`,
  styles: `* { box-sizing: border-box; }
body {
  margin: 0; min-height: 100vh; padding: 5vh 7vw; font-family: Georgia, serif; color: #f6ecff;
  background: repeating-radial-gradient(circle at 50% 120%, #2a1745 0 6vmin, #321c52 6vmin 12vmin);
}
small { font: 800 clamp(10px, 2.2vw, 13px) system-ui, sans-serif; letter-spacing: .18em; text-transform: uppercase; color: #d3b8ff; }
h1 { margin: .1em 0 .3em; font-size: clamp(28px, min(10vw, 16vh), 84px); font-style: italic; }
p { max-width: 40em; font-size: clamp(12px, 2.6vw, 18px); line-height: 1.45; }
input[type="radio"] { position: absolute; opacity: 0; }
label { display: inline-block; margin: .4em .6em .4em 0; padding: 1.6em 1.2em; min-width: 9em; cursor: pointer; text-align: center;
  border-radius: 3em 3em 6px 6px; background: linear-gradient(#ffd36e, #f08a4b); color: #3a1d0c; font: 750 clamp(11px, 2.4vw, 15px) system-ui, sans-serif;
  box-shadow: 0 0 1.6em #ffb45c88; }
label:hover, input:focus-visible + label { box-shadow: 0 0 2.4em #ffe3a0; }
form:has(input[type="radio"]:checked) label { opacity: .45; }
#left:checked + label, #right:checked + label { opacity: 1; outline: 3px solid #fff4d6; }
[id^="ending-"] { display: none; padding: 1em 1.2em; border-left: 4px solid #ffd36e; background: #ffffff14; animation: reveal .8s ease-out; }
form:has(#left:checked) #ending-left, form:has(#right:checked) #ending-right { display: block; }
button[type="reset"], input[type="reset"] { margin-top: .6em; padding: .6em 1.2em; border: 0; border-radius: 2em; cursor: pointer;
  background: #d3b8ff; color: #2a1745; font: 800 clamp(11px, 2.2vw, 14px) system-ui, sans-serif; }
@keyframes reveal { from { opacity: 0; translate: 0 .6em; } }
`,
  pages: {},
  review(page) {
    // A door is a radio a reader can pick by its label: one that names it
    // with for= or one that wraps it.
    const door = (/** @type {string} */ id) => {
      const radio = byId(page, id);
      const labelled =
        page.elements.some((element) => element.tag === "label" && element.attrs.for === id && !!element.text) ||
        !!radio?.ancestors.some((ancestor) => ancestor.tag === "label" && !!ancestor.text);
      return radio?.tag === "input" && typed(radio, "radio") && labelled ? radio : undefined;
    };
    const [leftDoor, rightDoor] = [door("left"), door("right")];
    // Radios share a group only by a name both carry. Unnamed, each is
    // its own group and a reader could tick both doors.
    const oneChoice = !!leftDoor?.attrs.name && leftDoor.attrs.name === rightDoor?.attrs.name;
    const left = byId(page, "ending-left")?.text;
    const right = byId(page, "ending-right")?.text;
    const replay = page.elements.some(
      (element) =>
        within(element, "form") &&
        typed(element, "reset") &&
        (element.tag === "button" || element.tag === "input"),
    );
    return {
      warnings: [],
      errors: [],
      checks: [
        { name: "Reader chooses between the left and right doors", passed: oneChoice },
        { name: "Left door has an ending", passed: !!left },
        { name: "Right door has its own ending", passed: !!right && right !== left },
        { name: "Reader can replay the loop", passed: replay },
      ],
    };
  },
};

const starterGame = parseGame(`title Star Catch
theme night
hero rocket
controls free
pace 3
lives 3
blaster off
goal score 10
group 1 star drift point 4`);
/** @type {Project} */
const arcade = {
  id: "arcade",
  medium: "game",
  scripts: [player],
  title: "Arcade",
  level: "Easy",
  goal: "Describe a small game, play it, then change one thing at a time.",
  brief: "The arcade’s only game has nothing to dodge.\nDescribe the game you want, play it, then ask for one change at a time.",
  request: "Make a space game where my rocket shoots asteroids and collects stars. Win at 15 points.",
  act: "Press Play",
  hint: "Press Play in the preview. Arrows or WASD move, Space fires, P pauses and R restarts. Type /help in the terminal to see what a game can hold.",
  home: compile(starterGame),
  styles: arcadeStyles,
  pages: {},
  // [LAW:single-enforcer] The game's own rules decide whether it loads. The
  // checks are the project's goal: something to fear and something to earn.
  review(page) {
    const text = page.data[gameBlock];
    /** @type {import("./arcade.mjs").Game | undefined} */
    let game;
    /** @type {string[]} */
    const errors = [];
    if (text === undefined) errors.push("Missing the game's data block");
    else {
      try {
        game = parseGame(text);
      } catch (error) {
        errors.push("Game data · " + (error instanceof Error ? error.message : String(error)));
      }
    }
    const groups = game?.groups ?? [];
    const blasts = !!game?.blaster && groups.some((group) => group.contact === "hurt");
    return {
      warnings: [],
      errors,
      checks: [
        { name: "Something puts the player at risk", passed: groups.some((group) => group.contact === "hurt") },
        { name: "Player can earn points", passed: blasts || groups.some((group) => group.contact === "point") },
      ],
    };
  },
};

// [LAW:one-source-of-truth] The picker, the browser workspace and the
// downloaded kit read the same definitions.
export const projects = [boxOffice, hatchery, ghostLine, timeLoop, arcade];
// The project the picker opens on. The site's build writes its starter as
// the service plugin's saved files.
export const defaultProject = boxOffice;

/**
 * The saved files that start a project: its page, its stylesheet and the
 * project.json that names it.
 * @param {Project} chosen
 */
export const starter = (chosen) => ({
  "index.html": chosen.home,
  "poster.css": chosen.styles,
  "project.json": JSON.stringify({ project: chosen.id }) + "\n",
});

// [LAW:parse-dont-validate] The saved project.json becomes a Project, or
// fails naming the file and the projects it may name.
/** @param {string | undefined} saved the text of a saved project.json */
export function savedProject(saved) {
  const ids = projects.map((project) => project.id).join(", ");
  /** @type {unknown} */
  let id;
  try {
    id = JSON.parse(saved ?? "").project;
  } catch (cause) {
    throw new Error('project.json must hold {"project": id} with one of ' + ids + ".", { cause });
  }
  const found = projects.find((candidate) => candidate.id === id);
  if (!found) throw new Error("project.json names unknown project " + JSON.stringify(id) + ". Use one of " + ids + ".");
  return found;
}
