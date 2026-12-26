import { centre, click, drag, land, nextFrame, until } from "./runner";

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw Error(message);
}

// [LAW:behavior-not-structure] Smoke-check the published motion.html bundle's
// wiring: each scene mounts both RichJS and React WebGL stages, deep-links hold,
// and representative pointer and history controls work with zero faults.
async function visit() {
  const uncaught: string[] = [];
  window.addEventListener("error", (event) => {
    uncaught.push(
      event.error instanceof Error ? event.error.message : event.message,
    );
  });
  window.addEventListener("unhandledrejection", (event) => {
    uncaught.push(
      event.reason instanceof Error
        ? event.reason.message
        : String(event.reason),
    );
  });

  function healthy() {
    if (uncaught.length > 0) throw Error("Uncaught page error: " + uncaught[0]);
    const alert = document.querySelector<HTMLElement>("#error");
    if (alert?.textContent)
      throw Error("Playground fault: " + alert.textContent);
    return true;
  }

  const presented = () =>
    healthy() &&
    !!document.querySelector("#strip .stage[data-motion-presented]") &&
    !!document.querySelector("#panel .stage[data-motion-presented]");

  async function stagePoint(host: "strip" | "panel", command: string) {
    const btn = document.querySelector<HTMLButtonElement>(
      `#${host} [data-command="${command}"]`,
    );
    if (!btn) throw Error(`Missing stage control ${command} in ${host}`);
    btn.scrollIntoView({ block: "center", inline: "nearest" });
    await nextFrame();
    return centre(btn);
  }

  // 1. Default elastic scene mounts both WebGL hosts.
  await until("elastic benches present in RichJS and React", presented);

  // 2. Deep-link to joints, preserve across in-page #top anchor, and exercise grab.
  location.hash = "#scene=joints";
  await until(
    "joints benches present",
    () =>
      document
        .querySelector('[data-scene="joints"]')
        ?.getAttribute("aria-selected") === "true" && presented(),
  );
  location.hash = "#top";
  await nextFrame();
  check(
    document
      .querySelector('[data-scene="joints"]')
      ?.getAttribute("aria-selected") === "true",
    "In-page #top anchor reset the active scene",
  );
  const bob = await stagePoint("strip", "bob");
  await drag(bob, { x: bob.x + 28, y: bob.y - 8 });
  healthy();

  // 3. Switch to impacts, verify 250 ms fork forecast, canvas click, and Undo.
  document.querySelector<HTMLButtonElement>('[data-scene="impacts"]')!.click();
  check(
    location.hash === "#scene=impacts",
    "Tab click did not update location.hash",
  );
  await until(
    "impacts benches present with 250 ms fork forecast",
    () =>
      presented() &&
      parseFloat(document.querySelector("#strip .peak")?.textContent ?? "0") >
        0,
  );
  await click(await stagePoint("strip", "target"));
  const undo = () =>
    document.querySelector<HTMLButtonElement>('#strip [data-action="undo"]');
  await until(
    "canvas strike enables Undo",
    () => healthy() && undo()?.disabled === false,
  );
  undo()!.click();
  await until(
    "Undo rewinds the strike",
    () => healthy() && undo()?.disabled === true,
  );

  // 4. Switch to thermal, pulse heat and deposit hot samples across RichJS and React.
  document.querySelector<HTMLButtonElement>('[data-scene="thermal"]')!.click();
  const readHash = () => location.hash;
  check(
    readHash() === "#scene=thermal",
    "Thermal tab click did not update location.hash",
  );
  await until(
    "thermal benches present with live frame",
    () =>
      presented() &&
      document.querySelector<HTMLButtonElement>(
        '#strip [data-action="pulse-heat"]',
      )?.disabled === false,
  );
  document
    .querySelector<HTMLButtonElement>('#strip [data-action="pulse-heat"]')!
    .click();
  document
    .querySelector<HTMLButtonElement>('#strip [data-action="drop-samples"]')!
    .click();
  await until(
    "thermal commit enables Undo",
    () =>
      healthy() &&
      document.querySelector<HTMLButtonElement>('#strip [data-action="undo"]')
        ?.disabled === false,
  );

  // 5. Switch to fracture, shatter a span into hot fragments, and verify Undo.
  document.querySelector<HTMLButtonElement>('[data-scene="fracture"]')!.click();
  check(
    readHash() === "#scene=fracture",
    "Fracture tab click did not update location.hash",
  );
  await until(
    "fracture benches present with live frame",
    () =>
      presented() &&
      document.querySelector<HTMLButtonElement>(
        '#strip [data-action="strike-centre"]',
      )?.disabled === false,
  );
  document
    .querySelector<HTMLButtonElement>('#strip [data-action="strike-centre"]')!
    .click();
  await until(
    "fracture strike enables Undo",
    () =>
      healthy() &&
      document.querySelector<HTMLButtonElement>('#strip [data-action="undo"]')
        ?.disabled === false,
  );
  await until("frame rate and peak interval during fracture", () => {
    const graph = document.querySelector("#strip .frame-graph")?.textContent;
    return healthy() && /\d FPS/.test(graph ?? "") && /\d ms peak/.test(graph ?? "");
  });

  return "verified playground benches";
}

land(visit());
