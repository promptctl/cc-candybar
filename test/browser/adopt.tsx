import { decodeAnsi } from "@promptctl/rich-js";
import type { Adoption } from "./adoption";
import { pickOnBar, press, takeClipboard, takeDownloads, until } from "./runner";

// [LAW:verifiable-goals] An author on the built homepage, as a visitor opens
// it on Qwen's recipe, picks the moving /health reading with Inspect. The
// panel names its placement, its live value, the signal that drives its
// motion with the bound edge and effects, what WebKit adds and what the
// terminal shows instead, and what it reads. Its label moves with every
// probe while the panel stays on the same placement. Copy and Get service
// kit then hand over what a fresh project needs, which the phase returns.
// It runs on the page's own boot, so it reads the page through its DOM and
// moves it through the browser's trusted input, apart from the two
// boundaries the test owns: the clipboard and the downloaded file.
export async function adopt(): Promise<Adoption> {
  const copies = takeClipboard();
  const downloads = takeDownloads();
  // The page's element, named when it is missing.
  const one = <T extends Element>(scope: ParentNode, selector: string) => {
    const found = scope.querySelector<T>(selector);
    if (!found) throw Error(`The page shows no ${selector}`);
    return found;
  };

  await until("the workspace", () => !!document.querySelector("dialog.lab"));
  const lab = one<HTMLDialogElement>(document, "dialog.lab");
  const button = (scope: ParentNode, label: string) =>
    Array.from(scope.querySelectorAll<HTMLButtonElement>("button:enabled")).find((b) => b.textContent!.includes(label));
  await until("Explore workspace", () => !!button(lab, "Explore workspace"));
  await press(button(lab, "Explore workspace")!);
  await until("the workspace to open", () => !lab.querySelector(".launch"));

  await press(one(lab, "[data-inspect]"));
  await pickOnBar(lab, "/health");
  const panel = one<HTMLElement>(document, "#inspect");
  await until("the inspector to open on /health", () => !panel.inert && !!panel.querySelector(".reading-facts"));
  const heading = () => one(panel, ".reading-heading strong").textContent;
  const fact = (name: string) => {
    const term = Array.from(panel.querySelectorAll(".reading-facts dt")).find((dt) => dt.textContent === name);
    if (!term) throw Error(`The inspector shows no ${name}: ${panel.innerText}`);
    return term.nextElementSibling!.textContent!;
  };
  const expect = (name: string, ...parts: string[]) => {
    const shown = fact(name);
    const missing = parts.filter((part) => !shown.includes(part));
    if (missing.length) throw Error(`The inspector's ${name} reads ${JSON.stringify(shown)}, without ${missing.join(", ")}`);
    return shown;
  };
  const reading = heading();
  if (reading !== "plugins.service.health") throw Error(`The /health pick inspects ${reading}`);
  const placement = expect("Placement", "plugins.service.health");
  expect(
    "Motion",
    "Change · health = running/503",
    "running/503 → running/200 · flash + recoil + reflection",
    "WebKit adds the selected effects on that change",
    "Juiced briefly lights the changed reading",
  );
  expect("Reads", ".plugins.service.data.state", ".plugins.service.data.status");
  // The service probes on its own period, and each probe moves the label's
  // count while its signal holds: the panel follows the label and stays on
  // the placement the author picked. The author reads the panel below the
  // workspace, with the terminal scrolled out of view, where xterm pauses
  // its drawing: Live still moves.
  const first = expect("Live", "/health 503");
  panel.scrollIntoView({ block: "start" });
  const terminal = one(lab, ".xterm");
  const seen = await new Promise<boolean>((resolve) => {
    const observer = new IntersectionObserver(([entry]) => {
      observer.disconnect();
      resolve(entry!.isIntersecting);
    });
    observer.observe(terminal);
  });
  if (seen) throw Error("Reading the inspector leaves the terminal in view");
  await until("the next probe to move /health's label", () => fact("Live") !== first);
  if (heading() !== reading || fact("Placement") !== placement)
    throw Error(`After its label moved, the inspector shows ${heading()} at ${fact("Placement")}, not ${reading} at ${placement}`);
  expect("Live", "/health 503");
  // Save ANSI saves the frame the panel explains, still with the terminal
  // out of view: what Live read as it was pressed, or a probe later.
  const save = button(panel, "Save ANSI");
  if (!save) throw Error(`The inspector offers no Save ANSI: ${panel.innerText}`);
  const pressed = fact("Live");
  await press(save);
  await until("the bar's ANSI to download", () => downloads.length === 1);
  const ansi = decodeAnsi(new TextDecoder().decode((await downloads[0]!).bytes)).plain;
  const live = [pressed, fact("Live")];
  if (!live.some((value) => ansi.includes(value))) throw Error(`Save ANSI saved ${JSON.stringify(ansi)}, beside Live ${JSON.stringify(live)}`);

  const copy = button(panel, "Copy row config");
  if (!copy) throw Error(`The inspector offers no row of its own for /health: ${panel.innerText}`);
  await press(copy);
  await until("the copied row config", () => copies.length === 1);
  const kit = Array.from(document.querySelectorAll<HTMLButtonElement>(".file-buttons button")).find((b) => b.title === "Get service kit");
  if (!kit) throw Error("The page offers no Get service kit");
  await press(kit);
  await until("the service kit to download", () => downloads.length === 2);
  const { filename, bytes } = await downloads[1]!;
  if (!filename.endsWith(".zip")) throw Error(`Get service kit downloaded ${filename}`);
  return { config: copies[0]!, kitBase64: base64(bytes) };
}

const base64 = (bytes: Uint8Array) => {
  let binary = "";
  for (let at = 0; at < bytes.length; at += 0x8000) binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(binary);
};
