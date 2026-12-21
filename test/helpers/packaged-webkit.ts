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
          openingAttachment = command.attachment;
        }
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
  execFileSync("sh", ["bar-window-native/tests/direct-panel/build.sh", bin]);
  // [LAW:types-are-the-program] A probe is a script for the opener or the failure of an attached child. Only the opener takes a script, so no call can hand a script to the operation that never runs it.
  type ProbeRequest =
    | { operation: "opener"; script: string }
    | { operation: "failChild" };
  // [LAW:effects-at-boundaries] The hidden child may suspend evaluation; run JavaScript reads in the opener and pass child-realm objects explicitly.
  const openerScript = (script: string) =>
    `const opener=globalThis;const attachment=opener.testAttachments.get(marker)?.attachment;const window=Array.from(opener.testChildWindows.entries()).find(([id,child])=>!child.closed&&(id===attachment||child.document.body?.textContent.includes(marker)))?.[1];if(!window)return "__CANDYBAR_PROBE_MISSING__";const document=window.document;const webkit=window.webkit;const PointerEvent=window.PointerEvent;const MouseEvent=window.MouseEvent;const Event=window.Event;const getComputedStyle=window.getComputedStyle.bind(window);${script}`;
  let probeSequence = 0;
  // One write and its answer. A missing answer is returned as data, never retried here.
  const exchange = async (
    marker: string,
    request: ProbeRequest,
  ): Promise<ProbeReply> => {
    const id = `${process.pid}-${++probeSequence}`;
    const wire =
      request.operation === "opener"
        ? {
            id,
            marker,
            operation: request.operation,
            script: openerScript(request.script),
          }
        : { id, marker, operation: request.operation };
    const requestFile = path.join(assets, "probe.json"),
      replyFile = path.join(assets, "reply.json");
    fs.writeFileSync(requestFile + ".new", JSON.stringify(wire));
    fs.renameSync(requestFile + ".new", requestFile);
    let result: ProbeReply | undefined;
    await eventually(
      () => {
        if (!fs.existsSync(replyFile)) return false;
        const received = parseProbeReply(fs.readFileSync(replyFile, "utf8"));
        if (received.id !== id) {
          fs.unlinkSync(replyFile);
          return false;
        }
        fs.unlinkSync(replyFile);
        result = received;
        if (received.kind === "error") throw new Error(received.error);
        return true;
      },
      () => `the WebKit ${request.operation} probe to answer ${marker}`,
    );
    const response = result;
    if (!response)
      throw new Error("the WebKit probe answered without a response");
    return response;
  };
  // [LAW:no-ambient-temporal-coupling] The fixture answers when WebKit does,
  // which a child's replacement after its content process ends can hold
  // past any budget a test could name: both waits end at the answer or at
  // the test's end. A read may be asked again; a missing child is retried.
  const probe = async (marker: string, script: string): Promise<unknown> => {
    let value: unknown;
    await eventually(
      async () => {
        const response = await exchange(marker, {
          operation: "opener",
          script,
        });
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
      () => `an attached WebKit child for opener containing ${marker}`,
    );
    return value;
  };
  // A child failure is a write, so it is sent once. A retry could fail a child attached after the caller meant this one.
  const failChild = async (marker: string): Promise<boolean> => {
    const response = await exchange(marker, { operation: "failChild" });
    switch (response.kind) {
      case "error":
        throw new Error(response.error);
      case "missing":
        return false;
      case "value":
        return response.value === true;
    }
    throw new Error("the WebKit probe returned an unsupported reply case");
  };
  return { bundle, failChild, probe };
}
