import {
  RendererBridge,
  type RendererPage,
} from "../../src/window-app/renderer-bridge.js";
import { land } from "./runner";

// The page's one display, with WebKit's related windows faked: each open hands
// out a child the probe can see closed, and each attached view's ready() waits
// until the probe lets it finish. Only the bridge runs as shipped.
interface Child {
  readonly name: string;
  closed: boolean;
  readonly document: { body: { scrollTop: number } };
}

const post = { postMessage() {} };
Object.defineProperty(window, "webkit", {
  value: { messageHandlers: { renderer: post } },
});

function display() {
  const opened: Child[] = [];
  const disposed: string[] = [];
  const finish: Array<(failure?: Error) => void> = [];
  const page: RendererPage = {
    measure: () => () => {},
    attach(child, source) {
      const name = (child as unknown as Child).name;
      return {
        ready: () =>
          new Promise<void>((resolve, reject) => {
            finish.push((failure) => (failure ? reject(failure) : resolve()));
          }),
        update() {},
        dispose: () => disposed.push(`${source.session} ${name}`),
      };
    },
  };
  window.open = () => {
    const child = {
      name: `child ${opened.length + 1}`,
      closed: false,
      document: { body: { scrollTop: 0 } },
      close: () => {
        child.closed = true;
      },
      webkit: { messageHandlers: { renderer: post } },
    };
    opened.push(child);
    return child as unknown as Window;
  };
  const bridge = new RendererBridge();
  bridge.bind(page);
  const source = (session: string) => ({
    generation: "g",
    attachment: `${session}-attachment`,
    session,
  });
  for (const session of ["A", "B"])
    bridge.receive({ kind: "attachPanel", ...source(session) });
  const state = async (session: string, state: "covered" | "hidden") =>
    bridge.receive({
      kind: "panelState",
      ...source(session),
      state,
      reason: "probe",
    });
  const detach = async (session: string) =>
    bridge.receive({ kind: "detachPanel", ...source(session) });
  // The open children, by name.
  const open = () =>
    opened.filter((each) => !each.closed).map((each) => each.name);
  // Ends the oldest wait for a first picture, once the page has asked for it
  // after its earlier updates.
  const ready = async (failure?: Error) => {
    for (let turn = 0; !finish.length; turn++) {
      if (turn > 100) throw new Error("No document is waiting to be ready");
      await Promise.resolve();
    }
    finish.shift()!(failure);
  };
  return { state, detach, open, opened, disposed, ready };
}

const refusal = (run: Promise<unknown>) =>
  run.then(
    () => null,
    (error: unknown) => String(error),
  );

// A, B, A and B again. The switch to B follows A's hide. The switch back to A
// arrives before B's hide, as it can when B lets go of native's display or is
// lost: native has already emptied the display, so A's return ends B's visit.
async function switches() {
  const { state, open, opened, disposed, ready } = display();
  const first = state("A", "covered");
  await ready();
  await first;
  const afterA = open();
  await state("A", "hidden");
  const second = state("B", "covered");
  await ready();
  await second;
  const afterB = open();
  opened[1]!.document.body.scrollTop = 5;
  const third = state("A", "covered");
  await ready();
  await third;
  const afterReturn = open();
  await state("B", "hidden");
  const afterLateHide = open();
  const fourth = state("B", "covered");
  await ready();
  await fourth;
  return {
    afterA,
    afterB,
    afterReturn,
    afterLateHide,
    scrollTop: opened[3]!.document.body.scrollTop,
    disposed,
  };
}

// A visit hidden while it waits for its first picture, whose wait then fails
// after the next visit opened, and which then retires altogether.
async function lateFailure() {
  const { state, detach, open, opened, ready } = display();
  const first = state("A", "covered");
  await state("A", "hidden");
  const second = state("B", "covered");
  opened[1]!.document.body.scrollTop = 7;
  await ready(new Error("A's fonts never loaded"));
  const failure = await refusal(first);
  const afterFailure = open();
  await ready();
  await second;
  await detach("A");
  return {
    failure,
    afterFailure,
    scrollTop: opened[1]!.document.body.scrollTop,
    afterDetach: open(),
  };
}

land(
  (async () =>
    JSON.stringify({
      switches: await switches(),
      lateFailure: await lateFailure(),
    }))(),
);
