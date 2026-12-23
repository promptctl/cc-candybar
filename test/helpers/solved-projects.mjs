import { projects } from "../../examples/plugins/service/projects.mjs";

// A page for each project that meets every one of its goals, written as the
// small edit a visitor asks Qwen for.
const starter = (/** @type {string} */ id) => {
  const found = projects.find((project) => project.id === id);
  if (!found) throw new Error("No project " + id);
  return found.home;
};

export const solved = {
  "box-office": starter("box-office").replace('href="/book"', 'href="/tickets"'),
  hatchery: starter("hatchery")
    .replace("--shell: #f4e9d8; --spots: #c9b79c;", "--shell: teal; --spots: gold;")
    .replace("<h1>Unnamed egg</h1>", "<h1>Pip</h1>")
    .replace('<p id="creature"></p>', '<p id="creature">🐉 Pip says hello!</p>'),
  "ghost-line": starter("ghost-line").replace(
    `    <li>Hollow Hill</li>
    <li>Fogmoor</li>
    <li>Wraith End</li>
    <li>Lantern Quay</li>`,
    `    <li>Lantern Quay</li>
    <li>Hollow Hill</li>
    <li>Fogmoor</li>
    <li>Wraith End</li>`,
  ),
  "time-loop": starter("time-loop").replace(
    '    <p id="ending-right"></p>',
    `    <p id="ending-right">The clock runs backwards and you meet yourself coming the other way.</p>
    <button type="reset">Replay the loop</button>`,
  ),
};
