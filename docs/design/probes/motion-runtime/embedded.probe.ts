// The consumer's probe inside the bar as it ships: the packaged page, its CSP,
// the real renderer peer, and two attached session panels that are never
// ordered in. Needs `pnpm build` and the consumer's bundles; see README.md.
import fs from "node:fs";
import path from "node:path";
import { daemonArgs } from "../../../../src/daemon/acquire";
import { TEST_ENV } from "../../../../test/helpers/session-environment";
import { stagePanel } from "../../../../test/helpers/packaged-webkit";
import { frameRequest, renderBody } from "../../../../test/helpers/daemon-e2e";
import { spawnIsolatedDaemon } from "../../../../test/helpers/spawn-isolated-daemon";
import { testDir } from "../../../../test/helpers/test-end";

const out = process.env.MOTION_PROBE_OUT;
if (!out) throw new Error("set MOTION_PROBE_OUT to the consumer's build directory");
const SHIPPED_CSP = "default-src 'none'; script-src 'self'";

// One staged bar per CSP, since the peer reads its page once.
async function embedded(csp: string | null) {
  const root = testDir("ccb-motion-probe-");
  // The probe's IIFE build runs in the owner page beside the renderer, as a
  // motion library bundled into the bar would. A classic script may still
  // import a module, which the split build answers.
  const { bundle, probe, assets } = stagePanel(
    root,
    fs.readFileSync(path.join(out!, "iife", "page.js"), "utf8") +
      `;window.importModule = (url) => import(url).then((m) => "loaded " + Object.keys(m).length + " exports", (e) => e.name + ": " + e.message);
      window.injectScript = (src) => new Promise((done) => {
        const script = document.createElement("script");
        script.src = src;
        script.onload = () => done("loaded");
        script.onerror = () => done("refused");
        document.head.append(script);
      });`,
  );
  fs.copyFileSync(path.join(out!, "iife", "physics-script.js"), path.join(assets, "physics-script.js"));
  fs.cpSync(path.join(out!, "esm"), path.join(assets, "esm"), { recursive: true });
  fs.copyFileSync(path.join(out!, "esm", "add.wasm"), path.join(assets, "add.wasm"));
  const html = path.join(assets, "index.html");
  const shipped = fs.readFileSync(html, "utf8");
  const policy = /<meta http-equiv="Content-Security-Policy" content="([^"]*)">/;
  if (!shipped.match(policy)?.[1].startsWith(SHIPPED_CSP)) throw new Error("the packaged page's CSP changed; update SHIPPED_CSP");
  // A policy of null removes the meta element: WebKit's own file:// rules alone.
  fs.writeFileSync(html, csp === null ? shipped.replace(policy, "") : shipped.replace(SHIPPED_CSP, csp));

  const config = path.join(root, "panel.json");
  fs.writeFileSync(
    config,
    JSON.stringify({
      globals: { renderer: "web" },
      variables: { marker: { kind: "input", path: "model.display_name" } },
      segments: { mark: { template: "{{ .marker }}" } },
      root: { h: ["mark"] },
    }),
  );
  const daemon = await spawnIsolatedDaemon("ccb-motion-probe", (env) => ({
    bin: process.execPath,
    args: daemonArgs(path.resolve("dist/index.mjs"), env),
  }));
  const draw = (sid: string) => {
    const body = renderBody(sid, root, {}, ["cc-candybar", "--config", config]);
    return frameRequest(daemon.sockPath, {
      ...body,
      client: { kind: "node", bundle, source: null },
      env: { ...TEST_ENV, CC_CANDYBAR_NAME: "motion-probe" },
      hookData: { ...body.hookData, model: { id: "test", display_name: sid } },
    });
  };
  const [a, b] = ["motion-probe-a", "motion-probe-b"];
  await draw(a);
  await draw(b);
  // Runs in the owner's realm with `window` and `document` bound to panel A.
  const result = await probe(
    a,
    `const other = Array.from(opener.testChildWindows.values()).find((child) => !child.closed && child !== window);
     if (!other) return "__CANDYBAR_PROBE_MISSING__";
     const report = {
       webkit: opener.navigator.userAgent,
       ownerVisibility: opener.document.visibilityState,
       moduleImport: await opener.importModule("./esm/bare.js"),
       scriptInjection: await opener.injectScript("physics-script.js"),
       injectedPhysics: opener.motionPhysics ? await opener.motionPhysics.measure().catch((e) => e.name + ": " + e.message) : "no script",
       sameDocument: await opener.motionProbe.run({ windows: [window, window], framesMs: 1000 }),
       twoPanelsFrames: (await opener.motionProbe.run({ windows: [window, other], framesMs: 1000 })).framesTwoWindows,
     };
     return JSON.stringify(report);`,
  );
  return JSON.parse(result as string);
}

const reports: Record<string, unknown> = {};
afterAll(() => {
  fs.writeFileSync(path.join(out!, "embedded.json"), JSON.stringify(reports, null, 2));
});

test("the shipped CSP", async () => {
  reports.shipped = await embedded(SHIPPED_CSP);
}, 120_000);

test("the shipped CSP with WebAssembly compilation allowed", async () => {
  reports.wasmAllowed = await embedded(`${SHIPPED_CSP} 'wasm-unsafe-eval'`);
}, 120_000);

test("WebAssembly compilation, fetch and workers allowed", async () => {
  reports.wasmFetchWorker = await embedded(`default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'; worker-src blob:`);
}, 120_000);

test("no CSP at all", async () => {
  reports.noPolicy = await embedded(null);
}, 120_000);
