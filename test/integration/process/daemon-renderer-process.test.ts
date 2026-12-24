// [LAW:verifiable-goals] On a REAL daemon: the renderer runs in a process of
// its own, a renderer that dies is started again, and the bar the next one
// draws says the restart happened and what it cost.

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { textOf } from "../../../src/render/frame";
import { effectsOf, linksOf } from "../../../src/click/read";
import {
  effectsUrl,
  VERB_OPEN_VSCODE,
  VERB_RUN,
  VERB_SET_STATE,
} from "../../../src/click/wire";
import { DEFAULT_RENDERER_NAME } from "../../../src/daemon/foundations/renderer-name";
import { sessionIdOf } from "../../../src/daemon/foundations/session-id";
import { DISCLOSURE_CLOSED } from "../../../src/config/disclosure";
import { DISCLOSURE_GLYPH_CLOSE } from "../../../src/config/glyph-library";
import {
  click,
  drawnLink,
  hookData,
  observePane,
  render,
  renderBody,
  renderRequest,
  refusedClick,
  urlsOfAnsi,
} from "../../helpers/daemon-e2e";
import { spawnIsolatedDaemon } from "../../helpers/spawn-isolated-daemon";
import { heldGrandchild } from "../../helpers/held-grandchild";
import { SOURCE_ENTRY } from "../../../scripts/lib/daemon/process";
import { type IsolatedDaemonHandle } from "../../../scripts/lib/daemon/isolated";
import { eventually, testDir } from "../../helpers/test-end";

jest.setTimeout(30_000);

// Every renderer start the daemon logged, by pid, in order.
function rendererStarts(handle: IsolatedDaemonHandle): number[] {
  const log = fs.readFileSync(path.join(handle.stateDir, "daemon.log"), "utf8");
  return [...log.matchAll(/renderer main\[\d+\] started pid=(\d+)/g)].map((m) =>
    Number(m[1]),
  );
}

describe("the daemon's renderer process", () => {
  let handle: IsolatedDaemonHandle;
  let projectDir: string;

  beforeEach(async () => {
    projectDir = testDir("cc-candybar-rproc-");
    handle = await spawnIsolatedDaemon("cc-candybar-rproc");
  });

  test("draws the bar from its own process, and one killed is restarted with the bar saying so", async () => {
    const first = await render(handle.sockPath, "rproc", projectDir);
    expect(textOf(first).length).toBeGreaterThan(0);
    // Nothing is wrong before the end, so the warning that follows is its.
    expect(textOf(first)).not.toMatch(/⚠/);
    const [pid] = rendererStarts(handle);
    expect(pid).toBeDefined();
    expect(pid).not.toBe(handle.child.pid);

    const profileConfig = path.join(projectDir, "profile.json5");
    fs.writeFileSync(
      profileConfig,
      JSON.stringify({
        segments: { choice: { template: "profile-body" } },
        root: {
          h: [
            {
              kind: "group",
              name: "details",
              label: "details",
              open: true,
              children: ["choice"],
            },
          ],
        },
      }),
    );
    const profileSession = "rproc-profile";
    const drawProfile = () =>
      render(handle.sockPath, profileSession, projectDir, {}, [
        "cc-candybar",
        "--config-only",
        profileConfig,
      ]);
    const opened = await drawProfile();
    expect(textOf(opened)).toContain("profile-body");
    const close = linksOf(opened).find(({ url }) =>
      effectsOf(url).some(
        ({ verb, args }) =>
          verb === VERB_SET_STATE &&
          args[0] === profileSession &&
          args[2] === DISCLOSURE_CLOSED,
      ),
    );
    if (!close) throw new Error("the profile fixture drew no close action");
    await click(handle.sockPath, close.url);
    expect(textOf(await drawProfile())).not.toContain("profile-body");

    process.kill(pid!, "SIGKILL");
    await eventually(
      () => rendererStarts(handle).length === 2,
      () => "the renderer to be started again",
    );
    expect(rendererStarts(handle)[1]).not.toBe(pid);
    // The first draw after the replacement starts carries the warning.
    const warned = await render(handle.sockPath, "rproc", projectDir);
    expect(textOf(warned)).toMatch(/⚠ \d/);
    const restored = textOf(await drawProfile());
    expect(restored).toContain("details");
    expect(restored).not.toContain("profile-body");
    const log = fs.readFileSync(
      path.join(handle.stateDir, "daemon.log"),
      "utf8",
    );
    expect(log).toMatch(
      /renderer main\[1\] killed by SIGKILL after \d+ s; next start in 1 s/,
    );
    const profileLoads = log
      .split("\n")
      .filter(
        (line) =>
          line.includes(" config loaded ") &&
          line.includes(`files=${profileConfig} `),
      );
    expect(profileLoads).toHaveLength(2);
    expect(log.indexOf(profileLoads[0]!)).toBeLessThan(
      log.indexOf("renderer main[1] killed by SIGKILL"),
    );
    expect(log.indexOf(profileLoads[1]!)).toBeGreaterThan(
      log.indexOf("renderer main[2] started pid="),
    );
  });

  test("publishes identical clickable addresses for a request and the tmux pane feed", async () => {
    const external = "https://example.test/page#section";
    const authored = "cc-candybar://open-vscode/fixture";
    const config = path.join(projectDir, "links.json5");
    fs.writeFileSync(
      config,
      `{
      globals: { renderer: "tmux" },
      segments: {
        body: { template: 'DISCLOSURE-BODY' },
        external: { template: '{{ link "${external}" "external" }}' },
        authored: { template: '{{ link "${authored}" "authored" }}' },
      },
      root: { h: [
        { kind: 'group', name: 'details', label: 'details', open: true, children: ['body'] },
        'external',
        'authored',
      ] },
    }`,
    );
    const session = "rproc-links";
    const args = ["cc-candybar", "--config", config];
    const request = await render(
      handle.sockPath,
      session,
      projectDir,
      {},
      args,
    );
    expect(linksOf(request)).toContainEqual({
      url: external,
      text: "external",
    });
    const requestLink = linksOf(request).find(
      ({ text }) => text === DISCLOSURE_GLYPH_CLOSE,
    )?.url;
    if (requestLink === undefined)
      throw new Error("request has no disclosure close");
    expect(textOf(request)).toContain("DISCLOSURE-BODY");
    expect(requestLink).toBe(
      drawnLink(handle.sockPath, requestLink, {
        renderer: DEFAULT_RENDERER_NAME,
        session: sessionIdOf(session),
      }),
    );
    const authoredLink = linksOf(request).find(
      ({ text }) => text === "authored",
    )?.url;
    if (authoredLink === undefined)
      throw new Error("request has no authored link");
    expect(authoredLink).toBe(drawnLink(handle.sockPath, authored));
    expect(effectsOf(authoredLink)).toEqual([
      { verb: VERB_OPEN_VSCODE, args: ["fixture"] },
    ]);
    const ansi = await renderRequest(
      handle.sockPath,
      renderBody(session, projectDir, {}, args),
    );
    expect(urlsOfAnsi(ansi)).toEqual(
      expect.arrayContaining([requestLink, external, authoredLink]),
    );

    const pane = observePane(handle.sockPath, session);
    try {
      const frame = await pane.waitFor(
        (text) => text.includes("DISCLOSURE-BODY"),
        "the pane's first frame",
      );
      const urls = urlsOfAnsi(frame);
      const paneLink = urls.find((url) => url === requestLink);
      if (paneLink === undefined)
        throw new Error("pane has no disclosure close");
      expect(urls).toContain(external);
      expect(urls).toContain(authoredLink);
      await click(handle.sockPath, paneLink);
      await pane.waitFor(
        (text) => !text.includes("DISCLOSURE-BODY"),
        "the pane after its click",
      );
    } finally {
      pane.close();
    }
  });

  test("a run from an earlier frame keeps its drawn arguments and environment", async () => {
    const config = path.join(projectDir, "run.json5");
    const record = path.join(projectDir, "observed.json");
    fs.writeFileSync(
      config,
      JSON.stringify({
        globals: { renderer: "tmux" },
        variables: {
          shown: { kind: "input", path: "model.display_name", type: "string" },
        },
        actions: {
          remember: {
            run: [
              process.execPath,
              "-e",
              'require("node:fs").writeFileSync(process.argv[1], JSON.stringify([process.argv[2], process.env.DRAWN]))',
              record,
              "{{ .shown }}",
            ],
            env: { DRAWN: "{{ .shown }}" },
          },
        },
        segments: { saved: { template: '{{ action "remember" .shown }}' } },
        root: { h: ["saved"] },
      }),
    );
    const session = "rproc-run";
    const args = ["cc-candybar", "--config", config];
    const draw = (value: string) =>
      renderRequest(handle.sockPath, {
        ...renderBody(session, projectDir, {}, args),
        hookData: {
          ...hookData(session, projectDir),
          model: { id: "fixture", display_name: value },
        },
      });
    const runUrl = (output: string): string => {
      const url = urlsOfAnsi(output).find((url) =>
        effectsOf(url).some(({ verb }) => verb === VERB_RUN),
      );
      if (url === undefined) throw new Error("frame has no run");
      return url;
    };
    const statuslineUrl = runUrl(await draw("first value"));

    const pane = observePane(handle.sockPath, session);
    const paneShowing = (text: string) =>
      pane.waitFor((plain) => plain.includes(text), `pane showing ${text}`);
    try {
      const paneUrl = runUrl(await paneShowing("first value"));
      expect(paneUrl).toBe(statuslineUrl);

      // The request carries the new input while the active pane draws the bar.
      await draw("second value");
      expect(runUrl(await paneShowing("second value"))).not.toBe(paneUrl);
      const displayed = effectsOf(statuslineUrl).find(
        ({ verb }) => verb === VERB_RUN,
      );
      if (displayed === undefined) throw new Error("missing displayed run");
      const outerOnly = drawnLink(
        handle.sockPath,
        effectsUrl([{ verb: VERB_RUN, args: displayed.args.slice(0, 3) }]),
      );
      await refusedClick(handle.sockPath, outerOnly, "bad-request");
      expect(fs.existsSync(record)).toBe(false);

      const wanted = JSON.stringify(["first value", "first value"]);
      for (const [surface, url] of [
        ["statusline", statuslineUrl],
        ["pane", paneUrl],
      ] as const) {
        await click(handle.sockPath, url);
        await eventually(
          () =>
            fs.existsSync(record) && fs.readFileSync(record, "utf8") === wanted,
          `the run's captured argv and env from the ${surface}`,
        );
        fs.unlinkSync(record);
      }
    } finally {
      pane.close();
    }
  });
});

test("a renderer outlives no daemon, even one killed with no cleanup", async () => {
  await using renderer = await heldGrandchild();
  // [LAW:behavior-not-structure] The renderer alone owns this socket. The
  // kernel closes it at exit, including while the orphan awaits reaping.
  // Unref leaves the renderer's lifetime to production. If the test ends
  // first, the socket's EOF releases a renderer that survived its daemon.
  const probe = `
    import { connect } from "node:net";
    if (process.argv[2] === "renderer") {
      const witness = connect(${renderer.port}, ${JSON.stringify(renderer.address)});
      witness.unref().resume().on("end", () => process.exit(1));
      witness.on("error", () => process.exit(1));
    }
  `;
  const handle = await spawnIsolatedDaemon("cc-candybar-rproc", (env) => {
    const entry = SOURCE_ENTRY(env);
    return {
      ...entry,
      args: [
        "--import",
        `data:text/javascript,${encodeURIComponent(probe)}`,
        ...entry.args,
      ],
    };
  });
  await render(handle.sockPath, "rproc", handle.stateDir);
  const witness = await renderer.connected();
  const [pid] = rendererStarts(handle);
  const parent = spawnSync("ps", ["-o", "ppid=", "-p", String(pid)], {
    encoding: "utf8",
  });
  expect(parent.status).toBe(0);
  expect(Number(parent.stdout.trim())).toBe(handle.child.pid);
  // Only the daemon receives this signal. The detached renderer has to
  // observe its lifeline ending on its own.
  expect(witness.destroyed).toBe(false);
  expect(handle.child.kill("SIGKILL")).toBe(true);
  await renderer.ended();
});
