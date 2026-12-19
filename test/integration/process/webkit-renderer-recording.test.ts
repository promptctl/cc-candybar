import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { gzipSync } from "node:zlib";
import { sendRender } from "../../../scripts/lib/daemon/requests";
import { daemonArgs } from "../../../src/daemon/acquire";
import { frameRequest, renderBody } from "../../helpers/daemon-e2e";
import { sessionProbe } from "../../helpers/stage-window-replay";
import {
  stagePanel,
  testWithVisiblePanels,
} from "../../helpers/packaged-webkit";
import { spawnIsolatedDaemon } from "../../helpers/spawn-isolated-daemon";
import { eventually, testDir } from "../../helpers/test-end";
import { windowTerminal } from "../../helpers/window-terminal";

testWithVisiblePanels(
  "record a live narrow pending cell and a statusline that grows to fit the WebKit menu",
  async () => {
    const root = testDir("ccb-replay-");
    const marker = "REPLAY";
    const { bundle, assets, probe } = stagePanel(
      root,
      sessionProbe("window-session") +
        "\nCandybarSession.captureWindowSession();",
    );
    const termRows = 48;
    fs.writeFileSync(path.join(assets, "fixture-terminal"), "");
    fs.writeFileSync(
      path.join(assets, "fixture-terminal-pose.json"),
      JSON.stringify({
        dx: 0,
        dy: 0,
        columns: 146,
        rows: termRows,
        state: "visible",
      }),
    );
    const config = path.join(root, "replay.json");
    const pipe = path.join(root, "source");
    execFileSync("mkfifo", [pipe]);
    fs.writeFileSync(
      config,
      JSON.stringify({
        globals: { renderer: "web", webTransitions: false, menuTimeout: 120 },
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
        root: {
          h: [{ seg: "mark", settings: { effect: "wheel" } }, "value", "end"],
        },
      }),
    );
    const terminal = await windowTerminal(root, "replay");
    await terminal.resize(146, termRows);
    const { tty, pane } = terminal;
    tty("split-window", "-d", "-h", "-l", "83", "-t", pane, "sleep 900");
    // Leave a pane below Claude so the bottom of its statusline is inside
    // the terminal. Resize the split later to exercise Claude's footer cap.
    tty("split-window", "-d", "-v", "-l", "5", "-t", pane, "sleep 900");
    const paneRows = () =>
      Number(tty("display-message", "-p", "-t", pane, "#{pane_height}"));
    const fullHeight = paneRows();
    terminal.paintFooter();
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
      { termCols: columns, termRows: fullHeight },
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
        `opener.recordedSession(${JSON.stringify(name)}); return opener.recordedSession().events.at(-1).layout.endRunX;`,
      );
    };
    await frameRequest(daemon.sockPath, request("ready"));
    const nativeGeometry = await probe(marker, "", "geometry");
    let lastReady: unknown;
    await eventually(
      async () => {
        const observation = (await show(`
          const bar=document.querySelector('main');
          const frames=opener.recordedSession().frames;
          const textOf=frame=>frame.dom.flat().map(run=>run.text??"").join("");
          const events=opener.recordedSession().events;
          return {
            readyFrame:frames.some(frame=>frame.dom.flat().some(run=>run.text.includes("held-width"))),
            text:bar?.textContent?.slice(0,180)??"",
            layout:{rows:bar?.children.length??0,clientHeight:bar?.clientHeight??0,lineHeight:bar?.style.lineHeight??""},
            children:Array.from(opener.testChildWindows.entries()).map(([attachment,child])=>({attachment,closed:child.closed,text:child.document.body?.textContent?.slice(0,120)??""})),
            panelStates:events.filter(event=>event.kind==="command"&&event.command?.kind==="panelState").slice(-5).map(event=>event.command),
            frames:frames.slice(-8).map(frame=>({session:frame.session,kind:frame.kind,text:textOf(frame).slice(0,120)}))
          };
        `)) as {
          readyFrame: boolean;
          text: string;
          layout: { rows: number; clientHeight: number; lineHeight: string };
          children: { attachment: string; closed: boolean; text: string }[];
          panelStates: unknown[];
          frames: { session: string; kind: string; text: string }[];
        };
        lastReady = { ...observation, nativeGeometry };
        return (
          observation.readyFrame && observation.text.includes("held-width")
        );
      },
      () => "live checkpoint narrow-ready; last=" + JSON.stringify(lastReady),
    );
    const before = (await show(
      'opener.recordedSession("narrow-ready"); return opener.recordedSession().events.at(-1).layout.endRunX;',
    )) as number;
    // Exercise a real hover trail and retained color paints without depending
    // on whether this native window is on an active physical display.
    await show(
      `const el=document.querySelector('[data-run]'); for(const x of [1,12]) el.dispatchEvent(new PointerEvent("pointermove",{bubbles:true,clientX:x,clientY:2}));return true`,
    );
    await eventually(
      async () =>
        (await show(`window.stepRecordedDisplay();
      const frames=opener.recordedSession().frames.filter(f=>f.kind==="paint");
      return new Set(frames.map(f=>JSON.stringify(f.rows))).size>=2;`)) ===
        true,
      "two distinct live local color paints",
    );
    // Exercise the positive trail case on a locked or reduced-motion Mac.
    // The recording includes these display inputs and real canvas pixels.
    // [LAW:no-ambient-temporal-coupling] The trail can fade between native
    // calls. Deliver the moves, step the pending frame and record it in one task.
    const trail = await show(`
      // [LAW:locality-or-seam] The probe runs in the opener; patch the attached page's media API.
      const query = Object.getOwnPropertyDescriptor(window.MediaQueryList.prototype,"matches");
      const motionQuery = "(prefers-reduced-motion: reduce)";
      const setReducedMotion = (matches) => Object.defineProperty(window.MediaQueryList.prototype,"matches",{...query, get(){
        return this.media === motionQuery ? matches : query.get.call(this);
      }});
      const hidden = Object.getOwnPropertyDescriptor(document,"hidden");
      try {
        Object.defineProperty(document,"hidden",{configurable:true,value:false});
        setReducedMotion(true);
        if (!window.matchMedia(motionQuery).matches) throw Error("Could not enable the reduced-motion test precondition");
        setReducedMotion(false);
        document.dispatchEvent(new Event("visibilitychange"));
        const canvas = document.querySelector("#prism-wake");
        const bar = document.querySelector("main");
        const bounds = canvas.getBoundingClientRect();
        for (const x of [bounds.left+8,bounds.left+38]) {
          bar.dispatchEvent(new PointerEvent("pointermove",{bubbles:true,clientX:x,clientY:bounds.top+8}));
        }
        window.stepRecordedDisplay();
        const checkpoint = opener.recordedSession("pointer-trail", window).events.at(-1);
        const scale = window.devicePixelRatio || 1;
        const x = Math.floor(4 * scale);
        const width = Math.min(Math.ceil(48 * scale), canvas.width - x);
        const height = Math.min(Math.ceil(24 * scale), canvas.height);
        const pixels = canvas.getContext("2d").getImageData(x,0,width,height).data;
        return {
          reducedMotion: window.matchMedia(motionQuery).matches,
          paintedAlongPath: pixels.some((v,i) => i % 4 === 3 && v > 0),
          recorded: checkpoint.layout.trailPainted,
        };
      } finally {
        if(hidden)Object.defineProperty(document,"hidden",hidden);else delete document.hidden;
        Object.defineProperty(window.MediaQueryList.prototype,"matches",query);
        document.dispatchEvent(new Event("visibilitychange"));
      }
    `);
    expect(trail).toEqual({
      reducedMotion: false,
      paintedAlongPath: true,
      recorded: true,
    });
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
    expect(before).toEqual(expect.any(Number));
    expect(waiting).toEqual(expect.any(Number));
    expect(Math.abs(Number(waiting) - Number(before))).toBeLessThanOrEqual(
      1 / 32,
    );
    await eventually(() => {
      let descriptor: number;
      try {
        descriptor = fs.openSync(
          pipe,
          fs.constants.O_WRONLY | fs.constants.O_NONBLOCK,
        );
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENXIO") return false;
        throw error;
      }
      try {
        fs.writeFileSync(descriptor, "recovered");
      } finally {
        fs.closeSync(descriptor);
      }
      return true;
    }, "the pending source reader");
    await mark(
      "recovered",
      "return document.querySelector('main').textContent.includes('recovered')",
    );
    // [LAW:behavior-not-structure] The tab's icon and selected label can
    // change without changing which control opens it.
    const press = async (action: string) => {
      await eventually(
        async () =>
          (await show(
            `const el=document.querySelector('[role=button][data-action="${action}"]'); if(!el)return false;el.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,button:0}));return true;`,
          )) === true,
        () => "the menu control " + action,
      );
    };
    await press("candybar.menu");
    await press("candybar.tab.look");
    // Use the actual statusline response for the next terminal observation.
    // A fixed-size synthetic footer would miss a broken reservation.
    let menuRows = 0;
    await eventually(async () => {
      menuRows = Number(
        await show(`
        const bar=document.querySelector("main");
        return bar.textContent.includes("fade in/out") ? bar.children.length : 0;`),
      );
      return menuRows > 5;
    }, "the open Look menu");
    const print = async (rows: number) => {
      const poll = await sendRender(
        daemon.sockPath,
        { ...request("pending"), termRows: paneRows() },
        "ansi",
      );
      if (!poll.ok || !("output" in poll))
        throw Error("missing ANSI statusline");
      expect(poll.output.trimEnd().split("\n")).toHaveLength(rows);
      terminal.printStatusline(poll.output);
    };
    await print(menuRows);
    await mark(
      "fitted-menu",
      `const bar=document.querySelector("main");
       const rows=bar.children.length;
       return bar.textContent.includes("fade in/out") && rows===${menuRows} &&
         bar.clientHeight===rows*16 && parseFloat(bar.style.lineHeight)===16 &&
         Math.abs(parseFloat(bar.style.fontSize)*0.60205-8)<0.01;`,
    );
    // Export while the capture is live. An event recorded before the bridge
    // serializes the returned arrays must belong only to the next export.
    const recording = await show(`
      const snapshot = opener.recordedSession();
      opener.recordedSession("after-export", window);
      if (snapshot.events.length !== snapshot.end.events)
        throw Error("a later event changed the exported recording");
      return snapshot;`);
    const encoded = gzipSync(JSON.stringify(recording));
    const output = process.env.CANDYBAR_SESSION_CAPTURE;
    if (output) fs.writeFileSync(output, encoded);
    expect(encoded.length).toBeGreaterThan(0);
    const requests = await show(
      "return opener.recordedSession().heights.length",
    );

    // In 20 rows Claude can print only five. Both ends of the full-size
    // WebKit menu must remain reachable inside that smaller rectangle.
    tty("resize-pane", "-y", "20", "-t", pane);
    await print(5);
    await eventually(
      async () =>
        (await show(`
      const bar=document.querySelector("main");
      if (bar.clientHeight!==80 || bar.scrollHeight<${menuRows * 16}) return false;
      bar.scrollTop=bar.scrollHeight;
      const bottom=bar.lastElementChild.getBoundingClientRect().bottom;
      bar.scrollTop=0;
      return Math.abs(bottom-80)<1 && Math.abs(bar.firstElementChild.getBoundingClientRect().top)<1;`)) ===
        true,
      "both ends of the scrollable menu at terminal size",
    );
    tty("resize-pane", "-y", String(fullHeight), "-t", pane);
    await print(menuRows);

    // A shorter menu keeps the same bottom row and needs no new rectangle.
    await press("candybar.about");
    await eventually(
      async () =>
        (await show(`
      const bar=document.querySelector("main");
      return bar.textContent.includes("About") && bar.children.length<${menuRows} &&
        Math.abs(bar.lastElementChild.getBoundingClientRect().bottom-${menuRows * 16})<1;`)) ===
        true,
      "About anchored below its spare rows",
    );
    await print(menuRows);
    await press("candybar.menu");
    await eventually(
      async () =>
        (await show(`
      const bar=document.querySelector("main");
      return bar.children.length===1 && opener.recordedSession().heights.at(-1).rows===1;`)) ===
        true,
      "the collapsed bar to release the menu rows",
    );
    await print(1);
    await eventually(
      async () =>
        (await show(
          'return document.querySelector("main").clientHeight===16',
        )) === true,
      "the panel to return to one terminal row",
    );
    // The terminal changed size twice and the user switched tabs. Only
    // closing the menu should have asked Claude to change its reservation.
    expect(
      await show(
        `return opener.recordedSession().heights.slice(${requests}).map(h=>h.rows);`,
      ),
    ).toEqual([1]);
  },
  75000,
);
