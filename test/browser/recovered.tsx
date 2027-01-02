import { operate, Service } from "../../examples/plugins/service/app.mjs";
import { defaultProject } from "../../examples/plugins/service/projects.mjs";
import type { Display, Examples, Guide } from "../../site/guide-api";
import { send, shownOf, until } from "./runner";
import { openReadings } from "./recovery";

// [LAW:verifiable-goals] What a saved edit changed lights on the Qwen bar as
// Chrome paints it, and nothing else on the bar does: a broken edit, a
// partial and a full recovery, a regression, a stop and a start each light
// exactly the readings whose outcome moved. A first observation, another
// probe of the same outcome, a restart that changed nothing, a repaint, a
// remounted bar and a page that was hidden replay nothing. Newer evidence
// takes over a wash or a landing in flight. Under reduced motion nothing
// lights, and every reading still says its counts and opens its control.
export async function recovered(guide: Guide) {
  const examples = (await (await fetch("./examples.json")).json()) as Examples;
  const files = examples.plugins.service;
  guide.installPlugin("service", files);
  const notices = guide.apply(examples.recipes.qwen, "qwen");
  if (notices.length) throw Error(notices.join("\n"));
  // [LAW:one-source-of-truth] Every outcome is the service's own report on a
  // document, or after its own controls, as the session publishes it. That
  // the session publishes it after a save, an undo, a test run or a restart
  // is the session test's to prove; this phase draws it.
  const original = files["index.html"]!;
  // [LAW:no-silent-failure] An edit that no longer matches the document
  // would leave it as it was, and the phase would wait on a bar that never
  // changes.
  const edit = (html: string, from: string, to: string) => {
    if (!html.includes(from)) throw Error(`The service's index.html no longer holds ${from}`);
    return html.replace(from, to);
  };
  const repaired = edit(original, "/book", "./tickets?seat=4#pay");
  const unnamed = (html: string) => edit(html, "<h1>Afterglow</h1>", "");
  const stage = openReadings(guide);
  const { player, bar } = stage;
  // The page's own player, listening once a step hides the tab.
  let unlisten = () => {};
  const hide = (hidden: boolean) => {
    Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => (hidden ? "hidden" : "visible") });
    document.dispatchEvent(new Event("visibilitychange"));
  };
  let drawn: Display | undefined;
  const show = () => stage.draw(drawn!);
  // The service's report, as an idle session publishes it.
  const report = (service: Service) =>
    guide.setData("service", JSON.stringify({ ...service.snapshot(), agent: { busy: false, undo: false, label: "Ready" } }));
  // Waits for the guide to draw what the bar `shows`, and shows it.
  const draw = async (shows: string) => {
    await until(`the bar shows ${shows}`, async () => {
      drawn = await guide.render({ width: 100, rows: 12 });
      if (!drawn.window) throw Error("Expected the WebKit window renderer");
      return shownOf(drawn).includes(shows);
    });
    return show();
  };
  const publish = async (service: Service, shows: string) => {
    report(service);
    return draw(shows);
  };
  try {
    const failing = new Service(defaultProject, original, "");
    (await publish(failing, "/health 503")).check("The bar's first observation", []);
    failing.probe();
    (await publish(failing, `${failing.failures}/${failing.probes} failed`)).check("Another probe of the same outcome", []);
    (await show()).check("A repaint of the same readings", []);

    const broken = () => new Service(defaultProject, unnamed(original), "");
    const partial = () => new Service(defaultProject, unnamed(repaired), "");
    const healthy = () => new Service(defaultProject, repaired, "");
    const changed = ["boot", "tests", "health"];
    (await publish(broken(), "1 pass · 3 fail")).check("Removing the heading", ["boot", "tests"]);
    (await publish(partial(), "2 pass · 2 fail")).check("Fixing only the link", ["boot", "tests"]);
    (await publish(healthy(), "/health 200")).check("Full recovery", changed);

    // A save in the middle of a landing must still show its new result.
    (await publish(partial(), "2 pass · 2 fail")).check("Reverting the repair", changed);
    const landing = await publish(healthy(), "/health 200");
    landing.recoil("The second recovery", true);
    const interrupted = await publish(partial(), "2 pass · 2 fail");
    interrupted.check("A save interrupting a landing", changed, interrupted.recoil("The new result", false));
    const repairedServer = healthy();
    (await publish(repairedServer, "/health 200")).check("Recovery after interruption", changed);
    repairedServer.probe();
    (await publish(repairedServer, `${repairedServer.failures}/${repairedServer.probes} failed`)).check("Another healthy probe", []);

    // The second change renews Boot and Tests while /health goes dark
    // on the deadline of the first one.
    const regression = await publish(new Service(defaultProject, original, ""), "/health 503");
    regression.turn(80);
    const overlap = await publish(broken(), "1 pass · 3 fail");
    overlap.turn(90);
    overlap.check("An edit during the regression", ["boot", "tests"]);

    let server = operate(broken(), "stop", broken).service;
    (await publish(server, "Server stopped")).check("Stopping the server", ["server", "health"]);
    server = operate(server, "start", broken).service;
    (await publish(server, "Server running")).check("Starting the server", ["server", "health"]);
    server.probe();
    (await publish(server, `${server.failures}/${server.probes} failed`)).check("Repeated probe", []);
    server = operate(server, "restart", broken).service;
    (await publish(server, `${server.failures}/${server.probes} failed`)).check("Restarting the same document", []);
    // A failed startup. Only the title check still passes, keeping Tests
    // at the same outcome as the previous service.
    const failed = new Service(defaultProject, '<!doctype html><link rel="stylesheet" href="poster.css"><body><main><h1>Nothing to click</h1></main></body>', "", "Port in use");
    (await publish(failed, "Server failed")).check("A save that stopped the server", ["server", "boot", "health"]);

    stage.unmount();
    (await publish(new Service(defaultProject, original, ""), "Server running")).check("A remounted bar", []);
    // A tab hidden as the browser reports one, through the page's own
    // player: hiding ends the display's lifetime and holds every draw until
    // the visitor returns. A recovery saved meanwhile is the returning bar's
    // first observation, not a change it replays. The player listens to the
    // end: stopping it ends the display's lifetime too, and the next change
    // would be a first observation, whatever it should have shown.
    unlisten = player.listen();
    hide(true);
    report(new Service(defaultProject, repaired, ""));
    hide(false);
    (await draw("/health 200")).check("A tab shown again after a recovery it missed", []);

    await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
    try {
      (await publish(partial(), "2 pass · 2 fail")).check("Under reduced motion", []);
      for (const [name, shows] of [["Server", "Server running"], ["Boot", "1 warn"], ["Tests", "2 pass · 2 fail"], ["/health", "/health 503"]] as const) {
        const control = Array.from(bar().querySelectorAll("button")).find(button => button.textContent!.includes(shows));
        if (!control || control.disabled || !control.textContent!.includes(shows))
          throw Error(`Under reduced motion, ${name} reads ${control?.textContent ?? "nothing"} ${control?.disabled ? "disabled" : ""}, not an operable ${shows}`);
      }
    } finally {
      await send("Emulation.setEmulatedMedia", { features: [] });
    }
  } finally {
    unlisten();
    Reflect.deleteProperty(document, "hidden");
    Reflect.deleteProperty(document, "visibilityState");
    stage.close();
  }
}
