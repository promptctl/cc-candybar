/* global window, MessageChannel, MessageEvent */
// Count the renderer's view reads and change notices per session. A test can
// hold the tasks a change posts, so a native state change lands before them.
const work = {
  views: new Map(),
  notices: new Map(),
  empty: new Set(),
  holds: new Map(),
  /** @type {(() => void)[]} */
  held: [],
  holding: false,
  flush() {
    for (const deliver of this.held.splice(0)) deliver();
  },
  // [LAW:behavior-not-structure] Compile in the page's own local script, so
  // WebKit applies its policy rather than a native inspector's privileges.
  async scriptPolicy() {
    const emptyModule = Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0);
    const { instance } = await WebAssembly.instantiate(emptyModule);
    let stringEval = "allowed";
    try {
      window.eval("1");
    } catch (error) {
      if (!(error instanceof EvalError)) throw error;
      stringEval = "blocked";
    }
    return { wasm: instance instanceof WebAssembly.Instance, stringEval };
  },
};
const count = (map, session) => map.set(session, (map.get(session) ?? 0) + 1);
Object.defineProperty(window, "panelWork", { value: work });
function observeLink(page) {
  const link = page.webkit.messageHandlers.toRenderer;
  if (link) {
    const send = link.postMessage.bind(link);
    const pending = new Set();
    work.settled = async () => {
      while (pending.size) await Promise.all(pending);
      await new Promise((resolve) => page.setTimeout(resolve, 0));
    };
    work.changed = (session, leaving) => {
      count(work.notices, session);
      page.receiveLink(JSON.stringify([{ session, leaving }]));
    };
    link.postMessage = (text) => {
      const request = JSON.parse(text);
      if (!["height", "view"].includes(request.kind)) return send(text);
      const { session } = request;
      count(work.views, session);
      const reply = send(text).then((value) => {
        const result = JSON.parse(value);
        if (request.kind === "height")
          return work.empty.has(session) ? "0" : value;
        const hold = work.holds.get(session);
        if (hold !== undefined) {
          result.sampledAt =
            page.performance.timeOrigin + page.performance.now();
          result.nextChangeMs = hold;
        }
        return JSON.stringify(result);
      });
      pending.add(reply);
      return reply.finally(() => pending.delete(reply));
    };
  }
}
observeLink(window);
const Channel = MessageChannel;
window.MessageChannel = class extends Channel {
  constructor() {
    super();
    const post = this.port2.postMessage.bind(this.port2);
    this.port2.postMessage = (data) => {
      if (work.holding)
        work.held.push(() =>
          this.port1.dispatchEvent(new MessageEvent("message", { data })),
        );
      else post(data);
    };
  }
};
