import { benches, display } from "./motion-benches";
import { centre, click, land, nextFrame, until } from "./runner";
export { mountBenchHost } from "./motion-benches";

function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw Error(message);
}

const turn = () => display.turn(1000 / 120);
function ready() {
  turn();
  const error = document.querySelector('[role="alert"]');
  if (error) throw Error(error.textContent!);
  return (
    benches.length === 2 &&
    document.querySelectorAll("[data-action=shatter-row]:enabled").length === 2
  );
}

async function verify() {
  await until("both fracture hosts", ready);
  for (const { kind, root, read } of benches) {
    const button = (key: string) =>
      root.querySelector<HTMLButtonElement>(`[data-command="${key}"]`)!;
    const action = (name: string) =>
      document.querySelector<HTMLButtonElement>(
        `#${kind} [data-action="${name}"]`,
      )!;
    root.scrollIntoView({ block: "center" });
    await nextFrame();
    const canvas = root.querySelector("canvas")!;
    const context = canvas.getContext("2d")!;
    for (const gaps of [2, 1]) {
      if (gaps === 1) {
        await click(centre(button("anvil")));
        await until(
          "raised floor",
          () => action("toggle-floor").ariaPressed === "true",
        );
      }
      // The other bench has been running under gravity while we struck this one.
      action("reset-spans").click();
      await until("fresh " + kind + " spans", () => {
        turn();
        return !action("shatter-row").disabled && read().pieces.length === 5;
      });
      const keys = ["pinL", "spanA", "spanB", "pinR", "anvil"];
      check(
        read()
          .members.map((m) => m.key)
          .join() === keys.join() && read().pieces.length === 5,
        kind + " extra material",
      );
      const top = button("pinL").getBoundingClientRect();
      const floor = button("anvil").getBoundingClientRect();
      check(
        keys
          .slice(1, 4)
          .every((k) => button(k).getBoundingClientRect().top === top.top),
        kind + " pin wrapped",
      );
      check(floor.top - top.bottom === gaps * top.height, kind + " wrong gap");
      if (kind === "strip") {
        const cell = top.width / 6;
        const origin = Math.round((root.clientWidth - 41 * cell) / 2);
        check(
          button("pinR").offsetLeft === origin + 34 * cell &&
            button("anvil").offsetLeft === origin + cell,
          "misplaced caps",
        );
      }
      const area = canvas.getBoundingClientRect();
      const band = (from: number, to: number) =>
        context.getImageData(
          Math.ceil(floor.left - area.left) + 2,
          Math.ceil(from - area.top) + 2,
          Math.floor(floor.width) - 4,
          Math.floor(to - from) - 4,
        ).data;
      const gap = () => band(top.bottom, floor.top);
      check(!gap().some((v) => v), kind + " painted an empty row");
      await click({ x: centre(button("anvil")).x, y: floor.top - 8 });
      turn();
      check(
        action("toggle-floor").ariaPressed === String(gaps === 1),
        kind + " gap toggled floor",
      );
      const warm = (pixels: Uint8ClampedArray) =>
        pixels.some((v, i) => i % 4 === 0 && v > 200 && v > pixels[i + 1]!);
      action("shatter-row").click();
      for (let tick = 0; tick < 12; tick++) turn();
      check(
        read().pieces.some((p) => p.status === "detached") && warm(gap()),
        kind + " hid chips above floor " + gaps,
      );
      const anvil = band(floor.top, floor.bottom);
      check(
        !warm(anvil) && anvil.every((v, i) => i % 4 !== 3 || v === 255),
        kind + " anvil did not occlude chips",
      );
      if (gaps === 2) {
        // Rewind the strike before checking an empty gap at the other height.
        await until(
          "recorded " + kind + " strike",
          () => !action("undo").disabled,
        );
        action("undo").click();
        await until("restored " + kind + " floor", () => {
          turn();
          return !action("shatter-row").disabled && read().pieces.length === 5;
        });
      }
    }
    action("reset-spans").click();
    await until("fresh spans over old debris in " + kind, () => {
      turn();
      return (
        !action("shatter-row").disabled &&
        read().members.every((m) => !m.fractured)
      );
    });
    check(
      read().pieces.some((p) => p.status === "detached") &&
        read().pieces.filter((p) => p.status === "fitted").length === 5,
      kind + " discarded old chips while replacing the spans",
    );
    action("shatter-row").click();
    turn();
    check(
      read().fractures.some((f) => f.key === "spanA") &&
        read().fractures.some((f) => f.key === "spanB"),
      kind + " missed a strike on fresh spans",
    );
  }
  benches.length = 0;
  document.querySelector<HTMLButtonElement>("[data-scene=impacts]")!.click();
  await until("gate with offset", () => {
    turn();
    return (
      benches.length === 2 &&
      !!document.querySelector("#strip [data-motion-presented]")
    );
  });
  const strip = benches.find((b) => b.kind === "strip")!;
  const target = strip.root.querySelector<HTMLButtonElement>(
    "[data-command=target]",
  )!;
  const gate = strip.root.querySelector<HTMLButtonElement>(
    "[data-command=gate]",
  )!;
  strip.root.style.width = "352px";
  await nextFrame();
  await nextFrame();
  turn();
  check(target.offsetWidth === 80, "gate resize did not refit");
  check(
    gate.offsetLeft - target.offsetLeft - target.offsetWidth === 6 * 8,
    "offset lost its space or caps",
  );
  check(strip.read().members.length === 3, "offset added material");
  return "verified fracture spacing";
}

land(verify());
