import { land, until } from "./runner";

// Visit each delivered page in the same browser. A preset name cannot
// express this curve, and the three destinations have unrelated units.
land((async () => {
  const frame = document.createElement("iframe");
  frame.width = "1240";
  frame.height = "860";
  document.body.append(frame);
  const page = () => frame.contentDocument!;
  const find = (selector: string) => page().querySelector<HTMLElement>(selector)!;
  async function navigate(go: () => void, ready: string) {
    const previous = page();
    go();
    await until(ready, () => page() !== previous && !!page()?.querySelector(ready));
  }
  function seek(selector: string, value: number) {
    const range = page().querySelector<HTMLInputElement>(selector)!;
    range.valueAsNumber = value;
    range.dispatchEvent(new Event("input", { bubbles: true }));
  }
  const curve = encodeURIComponent(JSON.stringify({ kind: "cubic", x1: 0, y1: 0, x2: 1, y2: 0 }));
  await navigate(() => {
    frame.src = "shatter.html?at=0&shatterEffect=burn#curve=" + curve;
  }, "#play:enabled");
  if (page().querySelector<HTMLSelectElement>("#shatterEffect")!.value !== "shatter" ||
      !find("#curveTrack").textContent?.includes("Custom"))
    throw Error("The transferred curve did not activate Shatter");
  await navigate(() => find('#curveLinks a[aria-label="Apply curve to Spin Paint"]').click(), "#code:enabled");
  seek("#time", 4);
  seek(".timeline input", 500);
  await until("halfway readings", () => find(".timeline output").textContent === "50.0%");
  for (const [name, value] of [["Shatter", "0.6875×"], ["Spin Paint", "17.25 rpm"], ["Shadow Play", "11.25°"]]) {
    const actual = find(`[aria-label="Apply to ${name}"] .card-info strong`).textContent;
    if (actual !== value) throw Error(name + " read " + actual + " instead of " + value);
  }
  find("#go").click();
  seek("#time", 4.1);
  if (!find("#meters").textContent?.includes("8,760")) throw Error("Missing extra paint");
  // A transient editor removes itself when closed. Its scheduled clock must resume.
  find("#play").click();
  find('[aria-label="Edit curve"]').click();
  await until("the editor is open for a frame", () => !!find("dialog[open]"));
  await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  const frozen = find("#elapsed").textContent;
  find("#curveCancel").click();
  await until("movement after closing the editor", () => find("#elapsed").textContent !== frozen);
  await navigate(() => find('button[aria-label="Apply to Shadow Play"]').click(), "#code:enabled");
  seek("#time", 0);
  const initial = find("#meters strong").textContent;
  seek("#time", 8);
  const turned = find("#meters strong").textContent;
  if (initial !== "34.9%" || turned !== "50.2%") throw Error("Transmission " + initial + " → " + turned);
  find("#code").click();
  if (!find("#source code").textContent?.includes("materialSpans")) throw Error("Missing optical example");
  return "transferred";
})());
