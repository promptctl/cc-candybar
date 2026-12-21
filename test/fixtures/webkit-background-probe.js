// Count real link reads while a session has no child. An empty first
// measurement keeps that session subscribed until it has rows to show.
function observeLink(page) {
  const work = {
    views: new Map(),
    empty: new Set(),
    changed(session) {
      page.receiveLink(JSON.stringify([{ session }]));
    },
  };
  Object.defineProperty(page, "panelWork", { value: work });
  const link = page.webkit.messageHandlers.toRenderer;
  if (!link) return;
  const send = link.postMessage.bind(link);
  link.postMessage = async (text) => {
    const { kind, session } = JSON.parse(text);
    if (kind !== "height" && kind !== "view") return send(text);
    work.views.set(session, (work.views.get(session) ?? 0) + 1);
    const result = await send(text);
    return kind === "height" && work.empty.has(session) ? "0" : result;
  };
}
observeLink(globalThis);
