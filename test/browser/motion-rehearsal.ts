import { centre, click, key, land, nextFrame, until } from "./runner";

function requireState(condition: unknown, message: string) {
  if (!condition) throw Error(message);
}

async function exercise() {
  function healthy() {
    const error = document.querySelector("#error")!.textContent;
    if (error) throw Error(error);
    return true;
  }
  function button(id: string, action: string) {
    return document.querySelector<HTMLButtonElement>(`#${id} [data-command="${action}"]`)!;
  }
  const status = (id: string) => document.querySelector(`#${id} .message`)?.textContent;
  const ready = (id: string) => healthy() &&
    !!document.querySelector(`#${id} [data-motion-presented]`) &&
    !!document.querySelector(`#${id} .compare:enabled`);
  await until("both installed layouts with forecasts", () => ready("strip") && ready("panel"));
  for (const id of ["strip", "panel"]) {
    const peak = parseFloat(document.querySelector(`#${id} .peak`)!.textContent!);
    const wait = parseFloat(document.querySelector(`#${id} .baseline`)!.textContent!);
    requireState(peak > wait && wait === 0, `Missing impact prediction for ${id}`);
  }
  // The stage is dark, so a dark filler would look just like empty space.
  const canvas = document.querySelector<HTMLCanvasElement>("#strip canvas[data-motion-view]")!;
  const area = canvas.getBoundingClientRect();
  const checks = button("strip", "checks").getBoundingClientRect();
  const gate = button("strip", "gate").getBoundingClientRect();
  const gap = { x: (checks.right + gate.left) / 2, y: checks.top + checks.height / 2 };
  const alpha = (x: number) => canvas.getContext("2d")!.getImageData(
    (x - area.left) * canvas.width / area.width, (gap.y - area.top) * canvas.height / area.height, 1, 1,
  ).data[3]!;
  requireState(alpha(checks.left + checks.width / 2) > 0 && alpha(gate.left + gate.width / 2) > 0 && alpha(gap.x) === 0,
    "Expected a transparent opening between Checks and Gate");
  await click(gap);
  requireState(status("strip") === "Ready · 0 pulses · Gate open", "The open gap activated a control");
  await click(centre(button("panel", "launch")));
  await until("the React launch", () => ready("panel") && button("panel", "launch").textContent === "Undo");
  requireState(button("strip", "launch").textContent === "Launch", "A launch crossed layouts");
  const panel = document.querySelector<HTMLElement>("#panel .stage")!;
  panel.style.width = "320px";
  await nextFrame();
  await until("the smaller React fit", () => ready("panel") && button("panel", "launch").offsetWidth < 100);
  button("panel", "checks").click();
  button("panel", "gate").click();
  await until("the closed gate", () => ready("panel") && !!status("panel")?.includes("1 pulse · Gate closed"));
  await until("the installed example reports React frame rate", () =>
    healthy() && /\d FPS/.test(document.querySelector("#panel .frame-graph")?.textContent ?? ""));
  button("panel", "launch").click();
  requireState(status("panel")?.includes("Undo unavailable"), "Rewound into an incompatible fit");
  panel.style.width = "";
  button("panel", "gate").click();
  await nextFrame();
  await until("the original fit", () => ready("panel") && button("panel", "launch").offsetWidth >= 100);
  button("panel", "launch").click();
  requireState(button("panel", "launch").textContent === "Redo", "Compatible rewind refused: " + status("panel"));
  await until("an independent Undo", () => ready("panel") && button("panel", "launch").textContent === "Redo");
  requireState(status("panel") === "Launch undone · 0 pulses · Gate open", "Undo kept a later pulse");
  requireState(document.querySelector("#panel")!.getAttribute("data-choice") === "wait",
    "The forecast still highlights the omitted launch");
  button("panel", "launch").click();
  await until("Redo", () => ready("panel") && status("panel") === "Launched · 1 pulse · Gate open");
  document.querySelector<HTMLButtonElement>("#panel .compare")!.click();
  requireState(!document.querySelector("#panel")!.hasAttribute("data-choice"),
    "The old experiment leaked into a fresh forecast");
  await click(centre(button("strip", "launch")));
  await until("a separate terminal launch", () => ready("strip") && button("strip", "launch").textContent === "Undo");
  document.querySelector<HTMLButtonElement>("#strip .restart")!.click();
  await until("a fresh strip", () => ready("strip") && button("strip", "launch").textContent === "Launch");
  requireState(status("panel") === "Launched · 1 pulse · Gate open", "Restart replaced another layout");
  for (const id of ["strip", "panel"]) {
    button(id, "gate").focus();
    await nextFrame();
    await key("Tab");
    requireState(document.activeElement === document.querySelector(`#${id} .compare`),
      `Leaving Gate skipped Compare in ${id}`);
  }
  const launch = button("strip", "launch");
  launch.focus();
  launch.click();
  requireState(launch.textContent === "Undo", "Focusing Launch swallowed its activation");
  document.querySelector<HTMLInputElement>("#record")!.click();
  await until("ordinary operation", () => ready("strip") && ready("panel"));
  button("panel", "launch").click();
  await until("a launch without history", () => ready("panel") && status("panel")?.startsWith("Launched") === true);
  requireState(button("panel", "launch").textContent === "Launch", "Offered Undo without history");
  return "independent histories";
}

land(exercise());
