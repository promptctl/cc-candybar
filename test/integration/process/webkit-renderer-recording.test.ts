import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { gzipSync } from "node:zlib";
import { sendRender } from "../../../scripts/lib/daemon/requests";
import { daemonArgs } from "../../../src/daemon/acquire";
import { frameRequest, renderBody } from "../../helpers/daemon-e2e";
import { sessionProbe } from "../../helpers/stage-window-replay";
import { stagePanel } from "../../helpers/packaged-webkit";
import { spawnIsolatedDaemon } from "../../helpers/spawn-isolated-daemon";
import { eventually, testDir } from "../../helpers/test-end";
import { windowTerminal } from "../../helpers/window-terminal";

(process.platform === "darwin" ? test : test.skip)(
  "record a live narrow pending cell and a menu shrunk to the reserved rows",
  async () => {
    const root = testDir("ccb-replay-");
    const marker = "REPLAY";
    const { bundle, assets, probe } = stagePanel(
      root,
      sessionProbe("window-session") +
        "\nCandybarSession.captureWindowSession();",
    );
    fs.writeFileSync(
      path.join(assets, "fixture-terminal"),
      "146 columns, 36 rows",
    );
    const config = path.join(root, "replay.json");
    const pipe = path.join(root, "source");
    execFileSync("mkfifo", [pipe]);
    fs.writeFileSync(
      config,
      JSON.stringify({
        globals: { renderer: "web", transitions: false, menuTimeout: 120 },
        variables: {
          phase: { kind: "input", path: "model.display_name" },
          delayed: {
            kind: "shell",
            command: "cat " + JSON.stringify(pipe),
            cache: { never: true },
          },
        },
        segments: {
          mark: { template: marker },
          value: {
            template:
              '{{ if eq .phase "pending" }}{{ .delayed }}{{ else }}held-width{{ end }}',
          },
          end: { template: '{{ link "https://example.org/replay" "END" }}' },
        },
        root: { h: ["mark", "value", "end"] },
      }),
    );
    const terminal = await windowTerminal(root, "replay");
    const { tty, pane } = terminal;
    tty("split-window", "-d", "-h", "-l", "83", "-t", pane, "sleep 900");
    tty("split-window", "-d", "-v", "-l", "26", "-t", pane, "sleep 900");
    const columns = Number(
      tty("display-message", "-p", "-t", pane, "#{pane_width}"),
    );
    const daemon = await spawnIsolatedDaemon("rp", (env) => ({
      bin: process.execPath,
      args: daemonArgs(path.resolve("dist/index.mjs"), env),
    }));
    const base = renderBody(
      "replay-session",
      root,
      { termCols: columns, termRows: 36 },
      ["cc-candybar", "--config", config],
    );
    const request = (phase: string) => ({
      ...base,
      ...terminal.hints,
      client: { kind: "node" as const, bundle, source: null },
      hookData: {
        ...base.hookData,
        model: { id: "fixture", display_name: phase },
      },
    });
    const show = (script: string) => probe(marker, script);
    const mark = async (name: string, condition: string) => {
      await eventually(
        async () => (await show(condition)) === true,
        () => "live checkpoint " + name,
      );
      return await show(
        `opener.recordedSession(${JSON.stringify(name)}); return document.querySelector('main').textContent;`,
      );
    };
    await frameRequest(daemon.sockPath, request("ready"));
    const before = await mark(
      "narrow-ready",
      "return opener.recordedSession().frames.some(f=>f.dom.flat().some(r=>r.text.includes('held-width'))) && document.querySelector('main').textContent.includes('held-width')",
    );
    const answer = await sendRender(
      daemon.sockPath,
      request("pending"),
      "frame",
    );
    expect(answer).toMatchObject({ ok: true, frame: {} });
    const waiting = await mark(
      "narrow-pending",
      "return document.querySelector('main').textContent.includes('…')",
    );
    expect(String(waiting).indexOf("END")).toBe(String(before).indexOf("END"));
    await fs.promises.writeFile(pipe, "recovered");
    await mark(
      "recovered",
      "return document.querySelector('main').textContent.includes('recovered')",
    );
    for (const label of ["🍫", "🎨 look •"]) {
      await eventually(
        async () =>
          (await show(
            `const el=Array.from(document.querySelectorAll('[role=button]')).find(n=>n.textContent.trim()===${JSON.stringify(label)}); if(!el)return false;el.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,button:0}));return true;`,
          )) === true,
        () => "the menu control " + label,
      );
    }
    await mark(
      "fitted-menu",
      "const bar=document.querySelector('main');const rows=bar.children.length;return rows===9 && bar.clientHeight===80 && Math.abs(rows*parseFloat(bar.style.lineHeight)-bar.clientHeight)<0.1;",
    );
    const recording = await show("return opener.recordedSession()");
    const encoded = gzipSync(JSON.stringify(recording));
    const output = process.env.CANDYBAR_SESSION_CAPTURE;
    if (output) fs.writeFileSync(output, encoded);
    expect(encoded.length).toBeGreaterThan(0);
  },
  75000,
);
