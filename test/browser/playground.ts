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

  function metric(host: string, label: string) {
    const names = document.querySelectorAll(`#${host} .metrics dt`);
    const name = Array.from(names).find((item) => item.textContent === label);
    return name?.nextElementSibling?.textContent ?? "";
  }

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
  const fire = (host: "strip" | "panel") =>
    document
      .querySelector<HTMLButtonElement>(
        `#${host} [data-action="fire-striker"]`,
      )!
      .click();
  await until(
    "the strikers settle at their stops",
    () =>
      healthy() &&
      document.querySelectorAll('.activity[data-activity="At rest"]').length ===
        2,
  );
  fire("panel");
  await until(
    "the React striker sends the plate into the bumper and settles",
    () =>
      healthy() &&
      parseFloat(metric("panel", "Plate impulse")) > 0 &&
      parseFloat(metric("panel", "Bumper impulse")) > 0 &&
      !!document.querySelector('#panel .activity[data-activity="At rest"]'),
  );
  const mount = document.querySelector<HTMLSelectElement>("#plate-mount")!;
  mount.value = "weld";
  mount.dispatchEvent(new Event("change", { bubbles: true }));
  await until(
    "switching mounts preserves the previous strike",
    () =>
      healthy() &&
      !!document
        .querySelector("#panel .status-line")
        ?.textContent?.includes("Weld") &&
      parseFloat(metric("panel", "Plate impulse")) > 0,
  );
  fire("strip");
  await until(
    "the RichJS striker hits the welded plate and settles",
    () =>
      healthy() &&
      parseFloat(metric("strip", "Plate impulse")) > 0 &&
      !!document.querySelector('#strip .activity[data-activity="At rest"]'),
  );
  check(
    parseFloat(metric("strip", "Bumper impulse")) === 0,
    "Welded plate reached the bumper",
  );
  const striker = await stagePoint("panel", "striker");
  await drag(striker, { x: striker.x + 28, y: striker.y - 8 });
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

  // 4. Pulse both finishes in RichJS and strike the polished plate in React.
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
      )?.disabled === false &&
      document.querySelector<HTMLButtonElement>(
        '#panel [data-action="strike-plate"]',
      )?.disabled === false,
  );
  document
    .querySelector<HTMLButtonElement>('#strip [data-action="pulse-heat"]')!
    .click();
  document
    .querySelector<HTMLButtonElement>('#panel [data-action="strike-plate"]')!
    .click();
  await until("matte cools faster after the same heat pulse", () => {
    const [matte = NaN, polished = NaN] = metric("strip", "Matte / Polished")
      .split(" / ")
      .map(parseFloat);
    return (
      healthy() &&
      matte > 680 &&
      polished > matte &&
      parseFloat(metric("strip", "Net radiation")) > 0
    );
  });
  await until(
    "the hammer converts mechanical energy to heat",
    () => healthy() && parseFloat(metric("panel", "Mechanical heat")) > 0,
  );
  document
    .querySelector<HTMLButtonElement>('#strip [data-action="drop-samples"]')!
    .click();
  await until(
    "the deposit adds a batch and enables Undo",
    () =>
      healthy() &&
      metric("strip", "Samples").startsWith("24 @") &&
      undo()?.disabled === false,
  );
  undo()!.click();
  await until(
    "Undo removes the deposit and leaves the heat pulse in history",
    () =>
      healthy() &&
      metric("strip", "Samples") === "0" &&
      undo()?.disabled === false,
  );

  // 5. Switch to fracture, shatter a span and verify Undo.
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
    return (
      healthy() && /\d FPS/.test(graph ?? "") && /\d ms peak/.test(graph ?? "")
    );
  });

  // Force both activations into the same browser turn. Undo must take the
  // pending Beta strike, leaving Alpha broken and available in history.
  const strikeButton = (action: string) =>
    document.querySelector<HTMLButtonElement>(
      `#strip [data-action="${action}"]`,
    )!;
  await until(
    "only Beta is intact",
    () =>
      healthy() &&
      strikeButton("strike-centre").disabled &&
      !strikeButton("strike-offcentre").disabled,
  );
  strikeButton("strike-offcentre").click();
  undo()!.click();
  await nextFrame();
  await until(
    "Undo cancelled the pending strike",
    () =>
      healthy() &&
      document
        .querySelector("#strip .status-line")!
        .textContent!.includes("Cancelled pending strike") &&
      strikeButton("strike-centre").disabled &&
      !strikeButton("strike-offcentre").disabled &&
      !undo()!.disabled,
  );

  // Cooling is an independent choice. Each change starts both hosts from
  // intact material, without carrying a previous run's temperatures or Undo.
  const heat = document.querySelector<HTMLSelectElement>("#fracture-heat")!;
  check(
    heat.value === "cooling",
    "Fracture should start with individual cooling",
  );
  const fresh = (withHeat: boolean) =>
    presented() &&
    ["strip", "panel"].every(
      (id) =>
        metric(id, "Detached") === "0 pieces" &&
        metric(id, "Peak / Anvil").includes(" K / ") === withHeat &&
        document.querySelector<HTMLButtonElement>(
          `#${id} [data-action="undo"]`,
        )!.disabled,
    );
  const collisions =
    document.querySelector<HTMLSelectElement>("#fracture-contacts")!;
  check(
    collisions.value === "scene",
    "Expected scene-only collisions at launch",
  );
  collisions.value = "all";
  collisions.dispatchEvent(new Event("change", { bubbles: true }));
  await until("full contact restarts both hosts with cooling", () =>
    fresh(true),
  );
  const shatter = document.querySelector<HTMLButtonElement>(
    '#panel [data-action="shatter-row"]',
  )!;
  shatter.click();
  shatter.click();
  await until(
    "full contact shatters the React row and retires the strike targets",
    () =>
      healthy() &&
      shatter.disabled &&
      parseInt(metric("panel", "Detached"), 10) > 0,
  );
  collisions.value = "scene";
  collisions.dispatchEvent(new Event("change", { bubbles: true }));
  await until("scene-only contacts reset both hosts", () => fresh(true));
  heat.value = "off";
  heat.dispatchEvent(new Event("change", { bubbles: true }));
  await until("fracture alone starts without temperature readings", () =>
    fresh(false),
  );
  heat.value = "cooling";
  heat.dispatchEvent(new Event("change", { bubbles: true }));
  await until("individual cooling restores both temperature readings", () =>
    fresh(true),
  );
  heat.value = "hot";
  heat.dispatchEvent(new Event("change", { bubbles: true }));
  await nextFrame();
  await until("fresh targets for a hot strike", () => fresh(true));
  strikeButton("shatter-row").click();
  await until(
    "hot fragments appear on the strip",
    () =>
      healthy() &&
      parseInt(metric("strip", "Detached"), 10) > 0 &&
      parseFloat(metric("strip", "Peak / Anvil")) > 1500,
  );
  undo()!.click();
  await until(
    "undo withdraws the heat and the rupture together",
    () => fresh(true) && parseFloat(metric("strip", "Peak / Anvil")) < 600,
  );

  return "verified playground benches";
}

land(visit());
