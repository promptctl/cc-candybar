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
  const glyphs = Array.from(document.querySelectorAll("label"))
    .find((label) => label.textContent?.startsWith("Glyphs"))!
    .querySelector("select")!;
  const typed = Array.from(glyphs.options).find((o) => o.text === "Type In");
  if (!typed) throw Error("No Type In paint");
  glyphs.value = typed.value;
  glyphs.dispatchEvent(new Event("change", { bubbles: true }));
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
}

const report = (message: string) => {
  document.body.textContent = message;
};
visit().then(
  () => report("replayed"),
  (error) => report(String(error)),
);
