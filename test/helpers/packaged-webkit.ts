import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { WINDOW_ASSETS } from "../../src/install/window-runtime";
import { panelProbes, parseProbeReply } from "./direct-panel-probe";
import { eventually } from "./test-end";
import {
  manifestOf,
  rendererAssetName,
  RUNTIME_MANIFEST,
} from "../../src/install/renderer-asset";
import { publishByRename } from "../../src/utils/atomic-write";

export function stageBundle(root: string): string {
  const bundle = path.join(root, "dist", "index.mjs");
  const manifest = manifestOf(
    fs.readFileSync(path.resolve("dist", RUNTIME_MANIFEST), "utf8"),
  );
  if (!manifest) throw new Error("incomplete test bundle");
  fs.mkdirSync(path.dirname(bundle));
  for (const name of [
    "index.mjs",
    rendererAssetName(manifest.renderer),
    RUNTIME_MANIFEST,
  ])
    fs.copyFileSync(path.resolve("dist", name), path.join(root, "dist", name));
  return bundle;
}

// [LAW:single-enforcer] Both packaged WebKit tests launch the private
// renderer. A process with no terminal observer cannot place a panel.
export function stageRenderer(root: string) {
  const bundle = stageBundle(root);
  const assets = path.join(root, "dist/bar-window");
  // [LAW:one-source-of-truth] Exercise the scripts an install actually stages.
  fs.mkdirSync(assets, { recursive: true });
  for (const name of WINDOW_ASSETS)
    fs.copyFileSync(
      path.resolve("dist/bar-window", name),
      path.join(assets, name),
    );
  const helperPath = path.join(root, "bin", "cc-candybar-window");
  fs.mkdirSync(path.dirname(helperPath));
  execFileSync("sh", [
    "bar-window-native/tests/direct-panel/build.sh",
    helperPath,
  ]);
  return { bundle, helperPath, assets };
}

export function stagePanel(root: string, extraProbe: string) {
  const { bundle, assets } = stageRenderer(root);
  const html = path.join(assets, "index.html");
  fs.writeFileSync(
    path.join(assets, "probe-scope.js"),
    `const receive = window.receiveWindow;
      window.testAttachments = new Map();
      window.testChildWindows = new Map();
      // Every child ever opened, so a test can see which are still open.
      window.testOpened = [];
      let openingAttachment;
      // [LAW:one-source-of-truth] Keep page references to the native owner's attached children by attachment identity.
      const openChild = window.open.bind(window);
      window.open = (...args) => {
        const child = openChild(...args);
        if (child) window.testOpened.push(child);
        if (openingAttachment && child) window.testChildWindows.set(openingAttachment, child);
        return child;
      };
      window.receiveWindow = command => {
        if (command.kind === 'attachPanel') {
          window.testAttachments.set(command.session, command);
        }
        if (command.kind === 'panelState' && command.state === 'covered') openingAttachment = command.attachment;
        if (command.kind === 'panelState' && ['unavailable','hidden'].includes(command.state)) window.testChildWindows.delete(command.attachment);
        if (command.kind === 'detachPanel') {
          window.testChildWindows.delete(command.attachment);
          if (window.testAttachments.get(command.session)?.attachment === command.attachment)
            window.testAttachments.delete(command.session);
        }
        try { return receive(command); }
        finally { openingAttachment = undefined; }
      };
      ${extraProbe}`,
  );
  fs.writeFileSync(
    html,
    fs
      .readFileSync(html, "utf8")
      .replace(
        "</head>",
        '<script defer src="probe-scope.js"></script></head>',
      ),
  );
  const { blockPaint, ...client } = panelProbes(async (request) => {
    const file = path.join(assets, "reply.json");
    publishByRename(path.join(assets, "probe.json"), JSON.stringify(request));
    await eventually(
      () => fs.existsSync(file),
      () => `the WebKit ${request.operation} probe to answer`,
    );
    const reply = parseProbeReply(fs.readFileSync(file, "utf8"));
    fs.unlinkSync(file);
    return reply;
  });

  // [LAW:one-source-of-truth] Use the current attachment even when the
  // child is suspended. A sibling can display the exact same text.
  const probe = (marker: string, script: string) =>
    client.owner(
      marker,
      `
      const opener = globalThis;
      const attachment = opener.testAttachments.get(marker)?.attachment;
      const window = opener.testChildWindows.get(attachment);
      if (!window || window.closed) throw new Error("Missing WebKit child for " + marker);
      const { document, webkit, PointerEvent } = window;
      const getComputedStyle = window.getComputedStyle.bind(window);
      ${script}`,
    );

  async function duringPaint<T>(
    marker: string,
    draw: () => Promise<T>,
  ): Promise<T> {
    const started = path.join(assets, "paint-started");
    const release = path.join(assets, "release-paint");
    const paint = blockPaint(marker).then((held) => {
      if (held !== true) throw new Error("WebKit did not hold the child");
    });
    try {
      await Promise.race([
        eventually(() => fs.existsSync(started), "the child to block"),
        paint.then(() => {
          throw new Error("WebKit did not hold the child");
        }),
      ]);
      return await draw();
    } finally {
      fs.writeFileSync(release, "");
      await paint;
    }
  }

  return { bundle, ...client, probe, duringPaint };
}
