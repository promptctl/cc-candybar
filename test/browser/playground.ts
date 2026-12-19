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
  const select = (label: string, name: string) => {
    const picker = Array.from(document.querySelectorAll("label"))
      .find((l) => l.textContent?.startsWith(label))?.querySelector("select");
    const choice = picker && Array.from(picker.options).find((o) => o.text === name);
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
  const seek = (at: number) => {
    const slider = document.querySelector<HTMLInputElement>('input[type="range"]')!;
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
  click("Copy moment link");
  await until("missing moment", () => !!copied);
  const hash = new URL(copied).hash;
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

  // [LAW:verifiable-goals] Reopen a wrapped return trip after turning
  // motion off. The visitor's own readings are the reference for this fit.
  location.hash = "event=webkit&columns=48&seed=813&at=1000&speed=normal";
  await until("missing wrapped return", () => !!button("Contact at") && button("ANSI → WebKit")?.ariaPressed === "true");
  const letters = text(".readings");
  select("Switch", "Shatter & Assemble");
  await until("unchanged return flight", () => !!button("Contact at") && text(".readings") !== letters);
  const shatter = text(".readings");
  copied = "";
  click("Copy moment link");
  await until("missing wrapped moment", () => !!copied);
  select("Switch", "Off");
  await until("switch still playing", () => !!document.querySelector(".play:disabled") && !!text(".stage")?.includes("WebKit"));
  location.hash = new URL(copied).hash;
  await until("lost wrapped moment", () =>
    button("ANSI → WebKit")?.ariaPressed === "true" && text(".readings") === shatter &&
    document.querySelector<HTMLInputElement>('input[type="number"]')?.value === "48" &&
    text("output")?.startsWith("1,000") === true,
  );
}

const report = (message: string) => {
  document.body.textContent = message;
};
visit().then(
  () => report("replayed"),
  (error) => report(String(error)),
);
