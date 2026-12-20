import { land, until } from "./runner";

// [LAW:behavior-not-structure] Drive the published page with its real
// bundles and fonts. Only clipboard access belongs to the test.
async function visit() {
  let copied = "";
  Object.defineProperty(navigator, "clipboard", {
    value: {
      writeText: async (value: string) => {
        copied = value;
      },
    },
  });
  const button = (label: string) =>
    Array.from(document.querySelectorAll("button")).find((b) => b.textContent?.includes(label));
  const click = (label: string) => {
    const target = button(label);
    if (!target || target.disabled) throw Error("Unavailable control " + label);
    target.click();
  };
  const text = (selector: string) => document.querySelector<HTMLElement>(selector)?.innerText;
  const field = (label: string) => {
    const target = Array.from(document.querySelectorAll("label")).find((l) => l.textContent?.startsWith(label));
    if (!target) throw Error("Missing field " + label);
    return target;
  };
  const select = (label: string, name: string) => {
    const picker = field(label).querySelector("select")!;
    const choice = Array.from(picker.options).find((o) => o.text === name);
    if (!choice) throw Error("Missing " + name + " in " + label);
    picker.value = choice.value;
    picker.dispatchEvent(new Event("change", { bubbles: true }));
  };
  async function copyMoment() {
    copied = "";
    click("Copy moment link");
    await until("the moment link is copied", () => !!copied);
    const url = new URL(copied);
    if (url.origin !== location.origin || url.pathname !== location.pathname || !url.hash)
      throw Error("Moment link does not reopen this playground");
    return url.hash;
  }
  const playhead = () => document.querySelector<HTMLInputElement>('input[aria-label="Playhead"]')!;
  const seek = (at: number) => {
    const slider = playhead();
    // Dispatch a user's DOM edit through React's input listener.
    slider.valueAsNumber = at;
    slider.dispatchEvent(new Event("input", { bubbles: true }));
  };
  await until("the fitted bar offers Kick swarm", () => !!button("Kick swarm"));
  click("¼×");
  seek(320);
  await until("Kick swarm is enabled in flight", () => button("Kick swarm")?.disabled === false);
  click("Kick swarm");
  await until("the kick offers Clear kick", () => !!button("Clear kick"));
  seek(1000);
  await until("contact shows at 1,000", () => !!button("Contact at") && !!text("output")?.startsWith("1,000"));
  const readings = text(".readings");
  const hash = await copyMoment();
  if (!hash.includes("event=ansi")) throw Error("Missing ANSI destination in moment");
  seek(0);
  await until("the rewind removes the contact", () => !button("Contact at"));
  // Reopen a link shared before the playground named the drawing format.
  location.hash = hash.replace("event=ansi", "event=juiced");
  await until("the reopened moment keeps its readings and ¼× speed", () => text(".readings") === readings && button("¼×")?.ariaPressed === "true");
  if (button("WebKit → ANSI")?.ariaPressed !== "true") throw Error("Wrong switch direction");
  location.hash = hash.replace("event=ansi", "event=web");
  await until("the switch runs ANSI → WebKit", () => button("ANSI → WebKit")?.ariaPressed === "true");
  click("ANSI startup");
  await until("ANSI startup clears the kick", () => !button("Clear kick"));
  seek(260);
  await until("the playhead paints at 260", () => !!text("output")?.startsWith("260"));
  const schedule = text(".cues");
  select("Glyphs", "Type In");
  await until(
    "Type In keeps the fitted entrance and its cues",
    () => !!text(".stage")?.includes("█") && !!text("output")?.startsWith("260") && text(".cues") === schedule,
  );
  click("Copy config");
  await until("the copied config holds the composition", () => copied.includes("forwardTypeIn"));
  click("● Live bar");
  await until("the live bar offers an enabled 🍫", () => !!text(".live-motion")?.includes("🍫") && button("🍫")?.disabled === false);
  click("🍫");
  await until("the live menu opens", () => !!text(".live-motion")?.includes("look"));

  // [LAW:verifiable-goals] A copied moment must restore the selected
  // switch and fitted flight even after the visitor turns motion off.
  const width = "48";
  const time = 1000;
  const returning = () => button("ANSI → WebKit")?.ariaPressed === "true" &&
    field("Columns").querySelector("input")?.value === width;
  location.hash = `event=webkit&columns=${width}&seed=813&speed=normal`;
  await until("the wrapped return trip shows Kick swarm", () => returning() && !!button("Kick swarm"));
  const effect = "Shatter & Assemble";
  select("Switch", effect);
  seek(time);
  await until("contact shows on the return at the playhead", () => !!button("Contact at") && playhead().valueAsNumber === time);
  const flight = text(".readings");
  const moment = await copyMoment();
  select("Switch", "Off");
  await until("the direct WebKit bar shows with no playback", () =>
    !!document.querySelector(".play:disabled") && playhead().max === "0" && !!text(".stage")?.includes("WebKit"));
  location.hash = moment;
  await until("contact shows after reopening", () => !!button("Contact at"));
  if (!returning() || field("Switch").querySelector("option:checked")?.textContent !== effect)
    throw Error("Reopening lost the switch, direction or width");
  if (playhead().valueAsNumber !== time || text(".readings") !== flight)
    throw Error("Reopening changed the playhead or flight readings");
}

land(visit().then(() => "replayed"));
