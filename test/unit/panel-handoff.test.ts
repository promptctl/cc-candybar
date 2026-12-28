import type { PanelHandoff } from "../../src/bar-window/panel-protocol";
import { DEFAULT_RENDERER_NAME as owner } from "../../src/daemon/foundations/renderer-name";
import { sessionIdOf } from "../../src/daemon/foundations/session-id";
import type { JuicedFrame } from "../../src/daemon/frame-feed";
import { PanelHandoffs } from "../../src/daemon/panel-handoff";

const session = sessionIdOf("live");
const juiced: JuicedFrame = {
  cells: {
    rows: [{ kind: "bar", runs: [{ text: "live" }] }],
    depth: "none",
    nextChange: Infinity,
    motion: "still",
    pending: [],
  },
  fit: { transitions: true, parts: [[{ kind: "body", key: "model" }]] },
};

function switching() {
  let last: JuicedFrame | undefined = juiced;
  const sent: PanelHandoff[] = [];
  const handoffs = new PanelHandoffs({
    clock: { after: () => () => {} },
    seed: () => 42,
    visible: () => false,
    printed: () => null,
    terminal: () => last,
    send: (_, __, event) => sent.push(event),
    released: () => {},
  });
  handoffs.selected(session, owner, "statusline", "window");
  // Changing engines closes the Juiced feed before WebKit has a panel.
  last = undefined;
  handoffs.arrive(session, "terminal");
  return { handoffs, sent };
}

test("the first inset after Juiced animates the last confirmed terminal drawing once", () => {
  const { handoffs, sent } = switching();
  expect(sent).toEqual([]);
  handoffs.bind(session);
  handoffs.arrive(session, { height: 1 });
  handoffs.arrive(session, { height: 1 });
  expect(sent).toMatchObject([
    {
      direction: "web",
      seed: 42,
      frame: { rows: [{ runs: [{ text: "live", body: "model" }] }] },
    },
  ]);
  handoffs.end(session, "complete", 42);
  expect(handoffs.owner(session)).toBeUndefined();
});

test("an inset with a different row count releases the switch without painting it", () => {
  const { handoffs, sent } = switching();
  handoffs.bind(session);
  handoffs.arrive(session, { height: 2 });
  expect(sent).toEqual([{ direction: "cancel", seed: 42 }]);
  expect(handoffs.owner(session)).toBeUndefined();
});
