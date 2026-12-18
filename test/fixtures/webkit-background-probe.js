/* global window, MessageChannel, MessageEvent */
// Count real renderer reads separately from terminal requests. Hold only
// tasks posted during the transition under test, so the native panel state
// can change before a previously posted refresh runs.
const work = {
  views: new Map(),
  empty: new Set(),
  /** @type {(() => void)[]} */
  held: [],
  holding: false,
  flush() {
    for (const deliver of this.held.splice(0)) deliver();
  },
};
Object.defineProperty(window, "panelWork", { value: work });
const renderer = window.CandybarRenderer;
window.CandybarRenderer = {
  ...renderer,
  windowEngineOf(ports) {
    const engine = renderer.windowEngineOf(ports);
    Object.assign(work, { changed: ports.changed });
    return {
      ...engine,
      view(session, pointer) {
        const view = engine.view(session, pointer);
        work.views.set(session, (work.views.get(session) ?? 0) + 1);
        return work.empty.has(session) ? { ...view, rows: [] } : view;
      },
    };
  },
};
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
