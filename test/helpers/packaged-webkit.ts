import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { eventually } from "./test-end";
import { sendDaemonRequest } from "./daemon-request";
import { PROTOCOL_VERSION } from "../../src/daemon/foundations/protocol";
import type { StatsSnapshot } from "../../src/daemon/foundations/stats-snapshot";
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

export type TestTerminalPlacement = {
  dx: number;
  dy: number;
  columns: number;
  rows: number;
  state: "visible" | "covered" | "hidden";
};
export function stagePanel(root: string, extraProbe = "") {
  const bundle = stageBundle(root);
  const assets = path.join(root, "dist/bar-window");
  fs.cpSync(path.resolve("dist/bar-window"), assets, { recursive: true });
  const html = path.join(assets, "index.html");
  fs.writeFileSync(
    path.join(assets, "probe-scope.js"),
    `const receive = window.receiveWindow;
      window.testAttachments = new Map();
      window.receiveWindow = command => {
        if (command.kind === 'attachPanel') window.testAttachments.set(command.session, command);
        return receive(command);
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
  const swift = fs
    .readdirSync("bar-window-native")
    .filter((name) => name.endsWith(".swift") && name !== "main.swift");
  execFileSync("swiftc", [
    "-o",
    bin,
    ...swift.map((name) => path.join("bar-window-native", name)),
    "scripts/bench/visible-window/native/FixtureTerminal.swift",
    "scripts/bench/visible-window/native/MarkerCapture.swift",
    "bar-window-native/tests/direct-panel/main.swift",
  ]);
  const probe = async (
    marker: string,
    script: string,
    operation?:
      | "close"
      | "geometry"
      | "reference"
      | "painted"
      | "processes"
      | TestTerminalPlacement,
  ): Promise<unknown> => {
    let value: unknown;
    await eventually(
      async () => {
        const request = path.join(assets, "probe.json"),
          reply = path.join(assets, "reply.json");
        fs.writeFileSync(
          request + ".new",
          JSON.stringify({
            marker,
            script,
            ...(typeof operation === "object"
              ? { operation: "placeTerminal", placement: operation }
              : { operation }),
          }),
        );
        fs.renameSync(request + ".new", request);
        await eventually(
          () => fs.existsSync(reply),
          () => "the WebKit fixture to answer " + marker,
        );
        const result = JSON.parse(fs.readFileSync(reply, "utf8"));
        fs.unlinkSync(reply);
        if (result.error) throw new Error(result.error);
        value = result.value;
        return result.missing !== true;
      },
      () => "a child WebKit view containing " + marker,
    );
    return value;
  };
  return { assets, bundle, probe };
}

// A busy renderer may miss the public status command's bounded reply at a
// menu or geometry change. Begin the paint interval with its actual counters.
export async function windowStats(
  socket: string,
  receivedLate?: (renderer: string) => Promise<boolean>,
): Promise<StatsSnapshot> {
  let snapshot: StatsSnapshot | undefined;
  let waiting = "renderer counters";
  await eventually(
    async () => {
      const reply = await sendDaemonRequest(socket, {
        v: PROTOCOL_VERSION,
        kind: "stats",
      });
      if (!reply.ok || !("stats" in reply)) throw Error(JSON.stringify(reply));
      for (const renderer of reply.stats.renderers) {
        if (
          renderer.process.kind === "not-running" ||
          renderer.stats.kind !== "failed"
        )
          continue;
        waiting = renderer.name + ": " + renderer.stats.reason;
        if (renderer.stats.reason.startsWith("no answer within ")) {
          if (await receivedLate?.(renderer.name)) continue;
          return false;
        }
        throw Error(waiting);
      }
      snapshot = reply.stats;
      return true;
    },
    () => waiting,
  );
  return snapshot!;
}
