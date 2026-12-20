import type { Adoption } from "./adoption";
import { press, until } from "./runner";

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
  let copied = "";
  // [LAW:verifiable-goals] exception: headless Chrome grants no clipboard,
  // so the test stands in for it, as the motion playground's phase does.
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText: async (text: string) => void (copied = text) },
  });
  // [LAW:verifiable-goals] exception: a download leaves the page, so the
  // test keeps the blob the page links to. The page still clicks its link.
  const downloads: Blob[] = [];
  const link = URL.createObjectURL.bind(URL);
  URL.createObjectURL = (blob: Blob | MediaSource) => (downloads.push(blob as Blob), link(blob));

  await until("the workspace", () => !!document.querySelector("dialog.lab"));
  const lab = document.querySelector<HTMLDialogElement>("dialog.lab")!;
  const button = (scope: ParentNode, label: string) =>
    Array.from(scope.querySelectorAll<HTMLButtonElement>("button:enabled")).find((b) => b.textContent!.includes(label));
  await until("Explore workspace", () => !!button(lab, "Explore workspace"));
  await press(button(lab, "Explore workspace")!);
  await until("the workspace to open", () => !lab.querySelector(".launch"));

  await press(lab.querySelector("[data-inspect]")!);
  const pick = () => Array.from(lab.querySelectorAll(".agent-shell > .grid-links button[data-pick]:enabled"))
    .find((b) => b.textContent!.includes("/health"));
  await until("/health to be pickable", () => !!pick());
  await press(pick()!);
  const panel = document.querySelector<HTMLElement>("#inspect")!;
  await until("the inspector to open on /health", () => !panel.inert && !!panel.querySelector(".reading-facts"));
  const heading = () => panel.querySelector(".reading-heading strong")?.textContent;
  const fact = (name: string) => {
    const term = Array.from(panel.querySelectorAll(".reading-facts dt")).find((dt) => dt.textContent === name);
    if (!term) throw Error(`The inspector shows no ${name} for ${heading()}: ${panel.innerText}`);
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
  const terminal = lab.querySelector(".xterm")!;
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

  const copy = button(panel, "Copy row config");
  if (!copy) throw Error(`The inspector offers no row of its own for /health: ${panel.innerText}`);
  await press(copy);
  await until("the copied row config", () => !!copied);
  const kit = Array.from(document.querySelectorAll<HTMLButtonElement>(".file-buttons button")).find((b) => b.title === "Get service kit");
  if (!kit) throw Error("The page offers no Get service kit");
  await press(kit);
  await until("the service kit to download", () => downloads.length === 1);
  const zip = downloads[0]!;
  if (zip.type !== "application/zip") throw Error(`Get service kit downloaded ${zip.type}`);
  const reader = new FileReader();
  reader.readAsDataURL(zip);
  await until("the kit to be read", () => reader.readyState === FileReader.DONE);
  return { config: copied, kit: reader.result as string };
}
