import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { eventually } from "./test-end";
import {
  manifestOf,
  rendererAssetName,
  RUNTIME_MANIFEST,
} from "../../src/install/renderer-asset";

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

type ProbeReply =
  | { id: string; kind: "value"; value: unknown }
  | { id: string; kind: "missing" }
  | { id: string; kind: "error"; error: string };

function parseProbeReply(json: string): ProbeReply {
  // [LAW:parse-dont-validate] Turn the native envelope into one complete reply case at the file boundary.
  const value: unknown = JSON.parse(json);
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("the WebKit probe returned a non-object response");
  const record = value as Record<string, unknown>;
  if (typeof record.id !== "string" || record.id.length === 0)
    throw new Error("the WebKit probe response has no request ID");
  if (typeof record.error === "string")
    return { id: record.id, kind: "error", error: record.error };
  if (record.missing === true) return { id: record.id, kind: "missing" };
  if (Object.prototype.hasOwnProperty.call(record, "value"))
    return { id: record.id, kind: "value", value: record.value };
  throw new Error("the WebKit probe response has no result");
}

export function stagePanel(root: string, extraProbe = "") {
  const bundle = stageBundle(root);
  const assets = path.join(root, "dist/bar-window");
  fs.cpSync(path.resolve("dist/bar-window"), assets, { recursive: true });
  const html = path.join(assets, "index.html");
  fs.writeFileSync(
    path.join(assets, "probe-scope.js"),
    `const receive = window.receiveWindow;
      window.testAttachments = new Map();
      window.testChildWindows = new Map();
      let openingAttachment;
      // [LAW:one-source-of-truth] Keep page references to the native owner's attached children by attachment identity.
      const openChild = window.open.bind(window);
      window.open = (...args) => {
        const child = openChild(...args);
        if (openingAttachment && child) window.testChildWindows.set(openingAttachment, child);
        return child;
      };
      window.receiveWindow = command => {
        if (command.kind === 'attachPanel') {
          window.testAttachments.set(command.session, command);
        }
        if (command.kind === 'panelState' && command.state === 'covered') openingAttachment = command.attachment;
        if (command.kind === 'panelState' && ['unavailable','hidden'].includes(command.state)) window.testChildWindows.delete(command.attachment);
        if (command.kind === 'detachPanel') window.testChildWindows.delete(command.attachment);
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
  const bin = path.join(root, "bin", "cc-candybar-window");
  fs.mkdirSync(path.dirname(bin));
  const built = process.env.CANDYBAR_TEST_PANEL_BINARY;
  if (built) fs.copyFileSync(built, bin);
  else
    execFileSync("sh", ["bar-window-native/tests/direct-panel/build.sh", bin]);
  let probeSequence = 0;
  const probe = async (
    marker: string,
    script: string,
    operation?:
      | "close"
      | "geometry"
      | "reference"
      | "painted"
      | "opener"
      | "show" | "hide" | "children" | "owner"
      | "child",
  ): Promise<unknown> => {
    let value: unknown;
    const probeOperation = operation ?? "opener";
    // [LAW:effects-at-boundaries] The hidden child may suspend evaluation; run JavaScript reads in the opener and pass child-realm objects explicitly.
    const probeScript =
      probeOperation === "opener"
        ? `const opener=globalThis;const attachment=opener.testAttachments.get(marker)?.attachment;const window=Array.from(opener.testChildWindows.entries()).find(([id,child])=>!child.closed&&(id===attachment||child.document.body?.textContent.includes(marker)))?.[1];if(!window)return "__CANDYBAR_PROBE_MISSING__";const document=window.document;const webkit=window.webkit;const PointerEvent=window.PointerEvent;const MouseEvent=window.MouseEvent;const Event=window.Event;const getComputedStyle=window.getComputedStyle.bind(window);${script}`
        : probeOperation === "child"
          ? `const opener=window.opener;${script}`
          : script;
    // [LAW:no-ambient-temporal-coupling] The fixture answers when WebKit does,
    // which a child's replacement after its content process ends can hold
    // past any budget a test could name: both waits end at the answer or at
    // the test's end.
    await eventually(
      async () => {
        const request = path.join(assets, "probe.json"),
          reply = path.join(assets, "reply.json");
        const id = `${process.pid}-${++probeSequence}`;
        fs.writeFileSync(
          request + ".new",
          JSON.stringify({
            id,
            marker,
            script: probeScript,
            operation: probeOperation === "owner" ? "opener" : probeOperation,
          }),
        );
        fs.renameSync(request + ".new", request);
        let result: ProbeReply | undefined;
        await eventually(
          () => {
            if (!fs.existsSync(reply)) return false;
            const received = parseProbeReply(fs.readFileSync(reply, "utf8"));
            if (received.id !== id) {
              fs.unlinkSync(reply);
              return false;
            }
            fs.unlinkSync(reply);
            result = received;
            if (received.kind === "error") throw new Error(received.error);
            return true;
          },
          () => `the WebKit ${probeOperation} probe to answer ${marker}`,
        );
        const response = result;
        if (!response)
          throw new Error("the WebKit probe answered without a response");
        switch (response.kind) {
          case "error":
            throw new Error(response.error);
          case "missing":
            return false;
          case "value":
            value = response.value;
            return true;
        }
        throw new Error("the WebKit probe returned an unsupported reply case");
      },
      () =>
        `an attached WebKit child for ${probeOperation} containing ${marker}`,
    );
    return value;
  };
  return { assets, bundle, probe };
}
