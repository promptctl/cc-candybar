// The WebKit renderer's control channel as its owner sees it: a panel the
// peer reports reaches the owner's panel ports, and only for a panel the
// channel attached. The peer is a fake launch; nothing needs macOS but the
// platform gate, which a non-darwin host meets as a failed launch.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  webkitChannel,
  type PanelPorts,
} from "../../src/daemon/webkit-channel";
import type { ChannelOpts, LaunchResult } from "../../src/proc/launcher";
import type { PanelGeometry } from "../../src/bar-window/panel-protocol";

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "wk-test-"));
  fs.mkdirSync(path.join(root, "bin"));
  fs.writeFileSync(path.join(root, "bin", "cc-candybar-window"), "");
  fs.mkdirSync(path.join(root, "dist"));
  const launched = Promise.withResolvers<ChannelOpts>();
  const written: string[] = [];
  const ended = Promise.withResolvers<LaunchResult>();
  const geometry: PanelGeometry[] = [];
  const panel: PanelPorts = {
    reset: () => {},
    geometry: (event) => geometry.push(event),
    input: () => {},
  };
  const channel = webkitChannel({
    clock: { after: () => () => {} },
    launcher: {
      launchChannel: (opts) => {
        launched.resolve(opts);
        return {
          pid: 1,
          write: (text) => written.push(text),
          end: () => {},
          ended: ended.promise,
        };
      },
    },
    entry: path.join(root, "dist", "index.js"),
    cwd: root,
    signal: new AbortController().signal,
    heard: { stdout: () => {}, stderr: () => {} },
    observed: () => {},
    panel,
  });
  return {
    root,
    channel,
    launched: launched.promise,
    written,
    ended,
    geometry,
  };
}

const line = (value: object) => JSON.stringify(value) + "\n";

(process.platform === "darwin" ? test : test.skip)(
  "a panel's content height reaches the owner's ports once the channel attached it",
  async () => {
    const f = fixture();
    try {
      f.channel.panels(["s1"]);
      const opts = await f.launched;
      const generation = String(opts.args?.at(-1));
      opts.heard.stdout(line({ kind: "engineReady", generation }));
      const attach = f.written
        .map(
          (text) => JSON.parse(text) as { kind: string; attachment?: string },
        )
        .find((message) => message.kind === "attachPanel");
      const source = {
        generation,
        session: "s1",
        attachment: attach!.attachment!,
      };
      opts.heard.stdout(
        line({
          kind: "contentHeight",
          ...source,
          attachment: "stale",
          rows: 2,
        }),
      );
      opts.heard.stdout(line({ kind: "contentHeight", ...source, rows: 3 }));
      expect(f.geometry).toEqual([
        { kind: "contentHeight", ...source, rows: 3 },
      ]);
    } finally {
      f.channel.end();
      f.ended.resolve({
        ok: true,
        stdout: "",
        stderr: "",
        exitCode: 0,
      });
      await f.channel.ended;
      fs.rmSync(f.root, { recursive: true, force: true });
    }
  },
);

(process.platform === "darwin" ? test.skip : test)(
  "off macOS the channel ends as a failed launch",
  async () => {
    const f = fixture();
    const result = await f.channel.ended;
    expect(result.ok).toBe(false);
    fs.rmSync(f.root, { recursive: true, force: true });
  },
);
