import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import type { Display, Guide } from "../../site/guide-api";
import { Bar } from "../../site/ui/bar";
import { pageBar } from "../../site/ui/controls";
import { Player } from "../../site/ui/player";
import { barHost, panelDocument, panelOf, preserveFrames, shatterOf, until } from "./runner";

// [LAW:one-source-of-truth] Run the page's own WebKit host. Both the
// prepared Shatter image and the interactive panel count as a first paint.
export function openStage(guide: Guide) {
  const host = barHost();
  const release = preserveFrames(host);
  const root = createRoot(host);
  const failures: string[] = [];
  const reported = () => {
    if (failures.length) throw Error(failures.join("\n"));
  };
  const player = new Player(guide, () => {}, (message) => void failures.push(message));
  return {
    host,
    player,
    reported,
    bar: () => panelOf(host).querySelector<HTMLElement>("main")!,
    async show(display: Display) {
      flushSync(() => root.render(<Bar surface={pageBar(display)} player={player} />));
      await until("the WebKit bar to paint", () => {
        reported();
        const canvas = panelDocument(host)?.querySelector<HTMLCanvasElement>("canvas[data-motion-view]");
        return !!shatterOf(host) || !!canvas?.getBoundingClientRect().width;
      });
    },
    unmount() {
      flushSync(() => root.render(null));
    },
    close() {
      release();
      root.unmount();
      host.remove();
      reported();
    },
  };
}
