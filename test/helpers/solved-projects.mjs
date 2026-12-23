import { compile, edit, gameBlock, parseGame } from "../../examples/plugins/service/arcade.mjs";
import { readPage } from "../../examples/plugins/service/html.mjs";
import { projects } from "../../examples/plugins/service/projects.mjs";

// A page for each project that meets every one of its goals, written as the
// small edit a visitor asks Qwen for.
const home = (/** @type {string} */ id) => {
  const found = projects.find((project) => project.id === id);
  if (!found) throw new Error("No project " + id);
  return found.home;
};

// The settings Qwen writes for the Arcade's drafted request, which asks for
// a new game.
export const arcadeChange =
  "clear\ntitle Rock Rally\ntheme space\nhero rocket\nblaster on\ngoal score 15\ngroup 1 asteroid fall hurt 4\ngroup 2 star drift point 3";
const arcadeStarter = parseGame(readPage(home("arcade")).data[gameBlock] ?? "");

export const solved = {
  "box-office": home("box-office").replace('href="/book"', 'href="/tickets"'),
  hatchery: home("hatchery")
    .replace("--shell: #f4e9d8; --spots: #c9b79c;", "--shell: teal; --spots: gold;")
    .replace("<h1>Unnamed egg</h1>", "<h1>Pip</h1>")
    .replace('<p id="creature"></p>', '<p id="creature">🐉 Pip says hello!</p>'),
  "ghost-line": home("ghost-line").replace(
    `    <li>Hollow Hill</li>
    <li>Fogmoor</li>
    <li>Wraith End</li>
    <li>Lantern Quay</li>`,
    `    <li>Lantern Quay</li>
    <li>Hollow Hill</li>
    <li>Fogmoor</li>
    <li>Wraith End</li>`,
  ),
  "time-loop": home("time-loop").replace(
    '    <p id="ending-right"></p>',
    `    <p id="ending-right">The clock runs backwards and you meet yourself coming the other way.</p>
    <button type="reset">Replay the loop</button>`,
  ),
  arcade: compile(edit(arcadeStarter, arcadeChange)),
};
