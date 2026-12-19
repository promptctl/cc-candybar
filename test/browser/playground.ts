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
  async function until(description: string, ok: () => boolean) {
    const start = performance.now();
    while (!ok()) {
      if (performance.now() - start > 3000) throw Error(description + " " + document.body.innerText.slice(0, 230));
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }
  async function copyMoment() {
    copied = "";
    click("Copy moment link");
    await until("missing moment link", () => !!copied);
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
  await until("no fitted bar", () => !!button("Kick swarm"));
  click("¼×");
  seek(320);
  await until("no flight", () => button("Kick swarm")?.disabled === false);
  click("Kick swarm");
  await until("missing impulse", () => !!button("Clear kick"));
  seek(1000);
  await until("no contact", () => !!button("Contact at") && !!text("output")?.startsWith("1,000"));
  const readings = text(".readings");
  const hash = await copyMoment();
  if (!hash.includes("event=ansi")) throw Error("Missing ANSI destination in moment");
  seek(0);
  await until("could not rewind", () => !button("Contact at"));
  // Reopen a link shared before the playground named the drawing format.
  location.hash = hash.replace("event=ansi", "event=juiced");
  await until("moment changed", () => text(".readings") === readings && button("¼×")?.ariaPressed === "true");
  if (button("WebKit → ANSI")?.ariaPressed !== "true") throw Error("Wrong switch direction");
  location.hash = hash.replace("event=ansi", "event=web");
  await until("missing return switch", () => button("ANSI → WebKit")?.ariaPressed === "true");
  click("ANSI startup");
  await until("missing startup", () => !button("Clear kick"));
  seek(260);
  await until("missing paint", () => !!text("output")?.startsWith("260"));
  const schedule = text(".cues");
  select("Glyphs", "Type In");
  await until(
    "lost the fitted entrance",
    () => !!text(".stage")?.includes("█") && !!text("output")?.startsWith("260") && text(".cues") === schedule,
  );
  click("Copy config");
  await until("composition missing from export", () => copied.includes("forwardTypeIn"));
  click("● Live bar");
  await until("no live menu button", () => !!text(".live-motion")?.includes("🍫") && button("🍫")?.disabled === false);
  click("🍫");
  await until("no menu", () => !!text(".live-motion")?.includes("look"));

  // [LAW:verifiable-goals] A copied moment must restore the selected
  // switch and fitted flight even after the visitor turns motion off.
  const width = "48";
  const time = 1000;
  const returning = () => button("ANSI → WebKit")?.ariaPressed === "true" &&
    field("Columns").querySelector("input")?.value === width;
  location.hash = `event=webkit&columns=${width}&seed=813&speed=normal`;
  await until("missing wrapped return trip", () => returning() && !!button("Kick swarm"));
  const effect = "Shatter & Assemble";
  select("Switch", effect);
  seek(time);
  await until("no contact on return", () => !!button("Contact at") && playhead().valueAsNumber === time);
  const flight = text(".readings");
  const moment = await copyMoment();
  select("Switch", "Off");
  await until("missing direct WebKit bar", () =>
    !!document.querySelector(".play:disabled") && playhead().max === "0" && !!text(".stage")?.includes("WebKit"));
  location.hash = moment;
  await until("no contact after reopening", () => !!button("Contact at"));
  if (!returning() || field("Switch").querySelector("option:checked")?.textContent !== effect)
    throw Error("Reopening lost the switch, direction or width");
  if (playhead().valueAsNumber !== time || text(".readings") !== flight)
    throw Error("Reopening changed the playhead or flight readings");
}

const report = (message: string) => {
  document.body.textContent = message;
};
visit().then(
  () => report("replayed"),
  (error) => report(String(error)),
);
